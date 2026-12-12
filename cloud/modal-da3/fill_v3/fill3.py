# Fill v3: real pixels (shell + re-projected) first, then texture copied from the same surface (image quilting on
# high-pass detail) over a local colour field that continues the real colours at the hole's edge.
import sys,json,numpy as np
from PIL import Image, ImageFilter
HF,SEEN,OUT=sys.argv[1:4]
def rs(a,w,h):return np.stack([np.asarray(Image.fromarray(a[...,k].astype('f4'),'F').resize((w,h),Image.BILINEAR)) for k in range(a.shape[2])],-1)
def pushpull(img,known):
    lv=[(img*known[...,None],known.astype(float))]
    while max(lv[-1][1].shape)>2:
        c,w=lv[-1];ph,pw=c.shape[0]%2,c.shape[1]%2
        # pad odd sizes with empty cells (never drop the last row or column)
        c=np.pad(c,((0,ph),(0,pw),(0,0)));w=np.pad(w,((0,ph),(0,pw)))
        h,W=c.shape[0],c.shape[1]
        lv.append((c.reshape(h//2,2,W//2,2,-1).sum((1,3)),w.reshape(h//2,2,W//2,2).sum((1,3))))
    c,w=lv[-1]
    mean=c.reshape(-1,c.shape[-1]).sum(0)/max(w.sum(),1e-6)
    col=np.where((w>0)[...,None],c/np.maximum(w,1e-6)[...,None],mean)
    for c,w in reversed(lv[:-1]):
        u=rs(col,c.shape[1]+(c.shape[1]%2),c.shape[0]+(c.shape[0]%2))[:c.shape[0],:c.shape[1]]
        own=c/np.maximum(w,1e-6)[...,None];a=np.clip(w,0,1)[...,None];col=own*a+u*(1-a)
    return col
def blur(a,f):h,w=a.shape[:2];return rs(rs(a,max(2,w//f),max(2,h//f)),w,h)
def erode(m,r):return np.asarray(Image.fromarray((m*255).astype('u1')).filter(ImageFilter.MinFilter(2*r+1)))>0
def dilate(m,r):return np.asarray(Image.fromarray((m*255).astype('u1')).filter(ImageFilter.MaxFilter(2*r+1)))>0
def quilt(hp,src_ok,todo,B=64,O=24,ncand=300,seed=0):
    rng=np.random.default_rng(seed);H,W,_=hp.shape;out=hp.copy();done=src_ok.copy()
    # candidate sources: blocks fully known, not the busiest ones (no copied objects)
    ii=np.cumsum(np.cumsum(np.pad(src_ok,((1,0),(1,0))).astype(np.int32),0),1)
    ys,xs=np.mgrid[0:H-B:4,0:W-B:4];full=(ii[ys+B,xs+B]-ii[ys,xs+B]-ii[ys+B,xs]+ii[ys,xs])==B*B
    ys,xs=ys[full],xs[full]
    if not len(ys):return out
    e=np.array([np.abs(hp[y:y+B,x:x+B]).mean() for y,x in zip(ys,xs)]);keep=(e<np.percentile(e,60))&(e>np.percentile(e,15));ys,xs=ys[keep],xs[keep]
    step=B-O;ramp=np.ones((B,B))
    for y0 in range(0,H-O,step):
        for x0 in range(0,W-O,step):
            y1,x1=min(y0+B,H),min(x0+B,W);need=todo[y0:y1,x0:x1]
            if not need.any():continue
            h,w=y1-y0,x1-x0;pick=rng.choice(len(ys),min(ncand,len(ys)),replace=False);cy,cx=ys[pick],xs[pick]
            ok=cy+h<=H;cy,cx=cy[ok],cx[ok]
            blocks=np.stack([hp[a:a+h,b:b+w] for a,b in zip(cy,cx)])
            ref=out[y0:y1,x0:x1];m=done[y0:y1,x0:x1]
            if m.any():err=(((blocks-ref[None])**2).sum(-1)*m[None]).sum((1,2))/m.sum()
            else:err=np.zeros(len(blocks))
            j=np.argsort(err)[:3];j=j[rng.integers(len(j))]
            # minimum-error cut through the left and top overlaps keeps what is already there on its side
            blk=blocks[j];E=((blk-ref)**2).sum(-1);keep=np.zeros((h,w),bool)
            def cut(E):
                c=E.copy()
                for r in range(1,c.shape[0]):
                    p=c[r-1];l=np.r_[np.inf,p[:-1]];rr=np.r_[p[1:],np.inf];c[r]+=np.minimum(np.minimum(l,p),rr)
                path=np.zeros(c.shape[0],int);path[-1]=int(np.argmin(c[-1]))
                for r in range(c.shape[0]-2,-1,-1):
                    q=path[r+1];lo=max(0,q-1);path[r]=lo+int(np.argmin(c[r,lo:q+2]))
                return np.arange(c.shape[1])[None,:]<path[:,None]
            oo=min(O,w,h)
            if m[:,:oo].any():keep[:,:oo]|=cut(np.where(m[:,:oo],E[:,:oo],1e9))
            if m[:oo,:].any():keep[:oo,:]|=cut(np.where(m[:oo,:],E[:oo,:],1e9).T).T
            keep&=m
            # feather the cut over a few pixels
            ka=np.asarray(Image.fromarray((keep*255).astype('u1')).filter(ImageFilter.BoxBlur(4))).astype(float)/255
            ka=np.where(m,ka,0.0)[...,None]
            sel=need
            out[y0:y1,x0:x1][sel]=(blk*(1-ka)+ref*ka)[sel]
            done[y0:y1,x0:x1]|=sel
    return out
def shiftfill(hp,src_ok,todo,rounds=40):
    # Copy big shifted pieces of real surface into the hole: few, large seams instead of many small blocks
    H,W,_=hp.shape;out=hp.copy();left=todo.copy();sh=(2*H,2*W)
    for _ in range(rounds):
        if left.sum()<200:break
        Ft=np.fft.rfft2(left.astype(float),sh);Fk=np.fft.rfft2(src_ok.astype(float),sh)
        c=np.fft.irfft2(Ft*np.conj(Fk),sh)  # c[d] = count of left pixels p with src_ok[p-d]... index d = p - q
        # offset d means source = p - d
        dy=np.fft.fftfreq(sh[0],1/sh[0]).astype(int)[:,None];dx=np.fft.fftfreq(sh[1],1/sh[1]).astype(int)[None,:]
        c[(dy**2+dx**2)<40**2]=0
        k=np.unravel_index(np.argmax(c),c.shape);oy,ox=int(dy[k[0],0]),int(dx[0,k[1]])
        ys,xs=np.where(left);sy,sx=ys-oy,xs-ox;g=(sy>=0)&(sy<H)&(sx>=0)&(sx<W)
        g[g]&=src_ok[sy[g],sx[g]]
        if g.sum()<50:break
        out[ys[g],xs[g]]=hp[sy[g],sx[g]];left[ys[g],xs[g]]=False
    out[left]=0
    return out
planes=json.load(open(HF+'/planes.json'))
for pl in planes:
    n=pl['name'];S=np.asarray(Image.open(f'{HF}/{n}.png').convert('RGB')).astype(float)
    hole=np.asarray(Image.open(f'{HF}/{n}_hole.png'))>0
    ins=np.asarray(Image.open(f'{HF}/{n}_inside.png'))>0 if n in('floor','ceiling') else np.ones(hole.shape,bool)
    Sn=np.asarray(Image.open(f'{SEEN}/{n}_seen.png').convert('RGB')).astype(float);Ks=np.asarray(Image.open(f'{SEEN}/{n}_seenmask.png'))>0
    K0=~hole
    # re-projected pixels take the local tone of the shell texture where both exist
    both=K0&Ks
    if both.sum()>500:
        D=blur(pushpull(S-Sn,both),8);Sn=Sn+D
    # isolated re-projected specks are noise: keep only solid seen areas
    Ks=dilate(erode(Ks,1),1)&Ks
    known=(K0|Ks)&ins;img=np.where(K0[...,None],S,Sn)
    knownE=erode(known,2)
    todo=~knownE&ins
    # blown-out window light is not wall colour: it does not spread into wall and ceiling holes
    import os
    cimg=img.copy();csrc=knownE.copy()
    if os.path.exists(f'{HF}/{n}_ctx.png'):
        C_=np.asarray(Image.open(f'{HF}/{n}_ctx.png').convert('RGB')).astype(float);Ck=~(np.asarray(Image.open(f'{HF}/{n}_ctx_hole.png'))>0)
        Ck=erode(Ck,2)&~knownE;cimg[Ck]=C_[Ck];csrc|=Ck
    lowsrc=csrc&~dilate(cimg.min(-1)>235,6)
    if lowsrc.sum()<1000:lowsrc=csrc
    if n.startswith('wall'):
        # walls continue round the corners: the neighbouring walls' first/last 60 cm also give the colour
        i=int(n[4:]);nw=sum(1 for p in planes if p['name'].startswith('wall'))
        def wl(j):
            m=f'wall{j%nw}';S2=np.asarray(Image.open(f'{HF}/{m}.png').convert('RGB')).astype(float);k=~(np.asarray(Image.open(f'{HF}/{m}_hole.png'))>0)
            k=erode(k,2)&~dilate(S2.min(-1)>235,6);return S2,k
        E=120;(pi,pk),(ni,nk)=wl(i-1),wl(i+1)
        ext=np.concatenate([pi[:,-E:],cimg,ni[:,:E]],1);em=np.concatenate([pk[:,-E:],lowsrc,nk[:,:E]],1)
        low=blur(pushpull(ext,em),32)[:,E:-E]
    else:
        low=blur(pushpull(cimg,lowsrc),32)
    # texture as a ratio to the local mean, so detail copied from a bright spot does not glare on a dark one
    hp=np.clip(img/(blur(img,32)+8.0),0.6,1.5)-1.0
    # sources: plain surface only, away from torn edges, glare and objects lying on it
    lum=img.mean(-1);en=blur(np.abs(hp).mean(-1,keepdims=True),8)[...,0]
    sat=img.max(-1)-img.min(-1);med=np.median(img[knownE],0);far=np.abs(img-med).sum(-1)
    busy=dilate((en>np.percentile(en[knownE],80))|(lum>235)|(sat>np.percentile(sat[knownE],88))|(far>np.percentile(far[knownE],85)),12)
    glare=dilate(img.min(-1)>235,30) if n!='floor' else np.zeros(knownE.shape,bool)
    src=erode(knownE,8)&~busy&~glare
    # too little plain surface to copy from: colour only, no copied texture (never repeat a window around)
    enough=lambda m:m.sum()>=0.05*max(1,(~knownE&ins).sum()) and m.sum()>=3000
    if enough(src):
        q=shiftfill(hp,src,~knownE)
    elif n.startswith('wall'):
        # too little plain wall here: copy texture from the walls on either side instead
        i=int(n[4:]);nw=sum(1 for p in planes if p['name'].startswith('wall'));parts=[];masks=[]
        for j in (i-1,i+1):
            m_=f'wall{j%nw}';S2=np.asarray(Image.open(f'{HF}/{m_}.png').convert('RGB')).astype(float);k2=~(np.asarray(Image.open(f'{HF}/{m_}_hole.png'))>0)
            hp2=np.clip(S2/(blur(S2,32)+8.0),0.6,1.5)-1.0;en2=blur(np.abs(hp2).mean(-1,keepdims=True),8)[...,0]
            ok2=erode(k2,8)&~dilate(S2.min(-1)>235,30)
            if ok2.any():ok2&=~dilate(en2>np.percentile(en2[ok2],80),12)
            parts.append(hp2);masks.append(ok2)
        ext=np.concatenate([parts[0],hp,parts[1]],1);em=np.concatenate([masks[0],np.zeros_like(knownE),masks[1]],1)
        todo_e=np.concatenate([np.zeros_like(masks[0]),~knownE,np.zeros_like(masks[1])],1)
        W0=parts[0].shape[1]
        q=shiftfill(ext,em,todo_e)[:,W0:W0+hp.shape[1]] if em.sum()>=3000 else np.zeros_like(hp)
    else:
        q=np.zeros_like(hp)
    q=q*0+np.asarray(q)
    # copied texture fades the further it gets from real surface, so repeats far out stay faint
    if n=='floor':
        # blown-out sunlight is not floor colour: keep the fill no brighter than most of the real floor
        lum_low=low.mean(-1,keepdims=True);cap=np.percentile(img[knownE].mean(-1),70)
        low=low*np.minimum(1.0,cap/np.maximum(lum_low,1))
    near=np.clip(blur(knownE[...,None].astype(float),40)[...,0]*3.0,0,1)[...,None]
    fill=low*(1.0+q*(0.3+0.5*near))
    out=np.where(knownE[...,None],img,fill)
    # soft 3 px seam
    edge=dilate(todo,3)&~todo;a=np.zeros(hole.shape);a[todo]=1
    a=np.asarray(Image.fromarray((a*255).astype('u1')).filter(ImageFilter.BoxBlur(3))).astype(float)/255;a=np.where(todo,1,a)[...,None]
    out=img*(1-a)+fill*a;out[~ins]=fill[~ins]
    Image.fromarray(out.clip(0,255).astype('u1')).save(f'{OUT}/{n}_final.jpg',quality=90)
    print(n,'real',round(float((knownE&ins).sum()/ins.sum()),3),'filled',round(float(todo.sum()/ins.sum()),3))
