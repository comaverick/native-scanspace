"""Hole patches evened out to the scanned surface around them: each patch keeps its fine texture, its broad tone comes from
the scan at the hole's edges, carried in smoothly (on walls mostly up and down: paint bands and corners run that way).
The wall patches behind pieces too: shown in place where the wall swelling into a piece is cut away.
usage: level_patches.py <scan dir> <pieces.json> <holefill dir>   (rewrites <holefill dir>/patches.glb in place)"""
import sys,json,struct,io,os
import numpy as np
from PIL import Image
from scipy import ndimage,sparse;from scipy.sparse.linalg import spsolve;from scipy.spatial import cKDTree
CT={5126:np.float32,5125:np.uint32,5123:np.uint16,5121:np.uint8};NC={'SCALAR':1,'VEC2':2,'VEC3':3,'VEC4':4}
def load(p):
    b=open(p,'rb').read();jl=struct.unpack('<I',b[12:16])[0];return json.loads(b[20:20+jl]),b[28+jl:]
def acc(g,B,i):
    a=g['accessors'][i];v=g['bufferViews'][a['bufferView']];o=v.get('byteOffset',0)+a.get('byteOffset',0);n=NC[a['type']];return np.frombuffer(B,CT[a['componentType']],a['count']*n,o).reshape(-1,n)
def img_raw(g,B,i):
    v=g['bufferViews'][g['images'][i]['bufferView']];o=v.get('byteOffset',0);return B[o:o+v['byteLength']]
def save(p,g,B,newimgs):
    """rewrite with replaced image bytes"""
    out=bytearray();vs=[]
    im={g['images'][i]['bufferView']:(i,d) for i,d in newimgs.items()}
    for k,v in enumerate(g['bufferViews']):
        o=v.get('byteOffset',0);d=im[k][1] if k in im else B[o:o+v['byteLength']]
        out.extend(b'\0'*(-len(out)%4));vs.append({**v,'byteOffset':len(out),'byteLength':len(d)});out.extend(d)
    out.extend(b'\0'*(-len(out)%4));g={**g,'bufferViews':vs,'buffers':[{'byteLength':len(out)}]}
    js=json.dumps(g).encode();js+=b' '*(-len(js)%4)
    open(p,'wb').write(struct.pack('<III',0x46546C67,2,28+len(js)+len(out))+struct.pack('<II',len(js),0x4E4F534A)+js+struct.pack('<II',len(out),0x4E4942)+bytes(out))

scan_dir,pj,hf=sys.argv[1:4];gi=go=f'{hf}/patches.glb'
info=json.load(open(pj));pv=json.load(open(f'{scan_dir}/room-preview.json'));sm=pv['metadata']['scanMesh']
fit=sm.get('roomFit') or {};poly=[np.array([p['x'],p['z']]) for p in (fit.get('floorPolygon') or pv['metadata']['floorPolygon'])]
b=open(f'{scan_dir}/mesh.bin','rb').read();_,ver,nv,ni=struct.unpack('<4I',b[:16]);fpv=11 if ver==2 else 8
V=np.frombuffer(b,np.float32,nv*fpv,16).reshape(nv,fpv);I=np.frombuffer(b,np.uint16,ni,16+nv*fpv*4).astype(int)
man=sm['keyframes'];P=[];C=[];N=[]
# not the room's own surface: the pieces, and all that goes when one moves or is never drawn (floor and wall hidden with
# it, torn bits, wall coloured by photos with the piece in front). Their dark and bright colours would be spread over the fill
gone=[p.get(k,[]) for p in info['pieces'] for k in('tris','underTris','looseTris')]+[info.get('trimmed',[]),info.get('swelling',[])]
gone+=list((json.load(open(f'{hf}/patches.json')).get('ghosts') or {}).values())
piece={tuple(int(v) for v in t) for l in gone for t in l}
rng=np.random.default_rng(0)
for ci,k in enumerate(man):
    f=f"{scan_dir}/{k['textureFile']}"
    try:im=np.asarray(Image.open(f).convert('RGB'))/255.
    except FileNotFoundError:continue
    t=I[k['indexOffset']:k['indexOffset']+k['indexCount']].reshape(-1,3)
    t=t[[ (ci,*r) not in piece for r in t.tolist()]]
    if not len(t):continue
    Q=V[t+k['vertexOffset']];n=np.cross(Q[:,1,:3]-Q[:,0,:3],Q[:,2,:3]-Q[:,0,:3]);A=np.linalg.norm(n,axis=1)/2;n/=2*A[:,None]+1e-12
    m=np.clip(np.ceil(A/.0001).astype(int),1,300);i=np.repeat(np.arange(len(t)),m);r1,r2=np.sqrt(rng.random(len(i))),rng.random(len(i))
    X=(1-r1)[:,None]*Q[i,0]+(r1*(1-r2))[:,None]*Q[i,1]+(r1*r2)[:,None]*Q[i,2]
    h,w=im.shape[:2];c=im[np.clip((X[:,4]*h).astype(int),0,h-1),np.clip((X[:,3]*w).astype(int),0,w-1)]
    g=X[:,8:11] if X.shape[1]>8 else np.array(k['colorGain'])[None]
    P.append(X[:,:3]);C.append(np.clip(c*np.where(g>0,g,1),0,1));N.append(n[i])
P,C,N=map(np.concatenate,(P,C,N));print(len(P),'room samples')
PL=json.load(open(f'{hf}/patches.json'));G=.03
planes={}
g,B=load(gi)
# the floor laid anew at the feet of the person scanning lies ON the scan: what the scan shows under it are shoes and a
# shadow, not the floor. No tone to go by, and no edge to fade into (all of the patch would turn into a smooth smear)
over=[acc(g,B,pr['attributes']['POSITION']).astype(float)[acc(g,B,pr['indices']).reshape(-1,3)].mean(1)[:,[0,2]]
      for nd in g['nodes'] if nd.get('name')=='hole__floor__feet' for pr in g['meshes'][nd['mesh']]['primitives']]
over=cKDTree(np.concatenate(over)) if over else None
def make(kind):
    if kind in('floor','ceiling'):
        y=PL['floorY'] if kind=='floor' else PL['ceilingY'];d=np.abs(P[:,1]-y);al=np.abs(N[:,1])>.8;uv=lambda X:X[:,[0,2]];av=1;tol=.07
    elif kind.startswith('wall') and kind[4:].isdigit():
        a,b_=poly[int(kind[4:])],poly[(int(kind[4:])+1)%len(poly)];t=(b_-a)/np.linalg.norm(b_-a);nn=np.array([-t[1],t[0]]);d=np.abs((P[:,[0,2]]-a)@nn);al=np.abs(N[:,[0,2]]@nn)>.8
        uv=lambda X:np.stack([(X[:,[0,2]]-a)@t,X[:,1]],1);av=10;tol=.10
    else:return None
    ok=(d<tol)&al
    if kind=='floor' and over is not None:
        i=np.where(ok)[0];ok[i[over.query(P[i][:,[0,2]],distance_upper_bound=.02)[0]<.02]]=False
    if ok.sum()<50:return None    # (a sliver of a wall the scan has nothing of: its patches keep their tone)
    U=uv(P[ok]);lo=U.min(0)-.4;hi=U.max(0)+.4;sh=np.ceil((hi-lo)/G).astype(int);q=((U-lo)/G).astype(int)
    c=np.zeros((*sh,3));n=np.zeros(sh);np.add.at(c,(q[:,0],q[:,1]),C[ok]);np.add.at(n,(q[:,0],q[:,1]),1)
    kn=n>=3;kn=ndimage.binary_opening(kn,np.ones((2,2)))
    if not kn.any():return None
    bl=lambda z:ndimage.gaussian_filter(z,2)
    c=np.where(kn[...,None],c/np.maximum(n,1)[...,None],0);F=np.stack([bl(c[...,k]) for k in range(3)],-1)/np.maximum(bl(kn.astype(float)),1e-6)[...,None]
    un=~kn;idx=-np.ones(sh,int);idx[un]=np.arange(un.sum());ii,jj=np.where(un);R,Co,Va=[],[],[];dg=np.full(len(ii),1e-9);rhs=np.zeros((len(ii),3))
    for di,dj,w in((1,0,1),(-1,0,1),(0,1,av),(0,-1,av)):
        a_,b2=ii+di,jj+dj;inn=(a_>=0)&(a_<sh[0])&(b2>=0)&(b2<sh[1]);dg+=w*inn;e=np.where(inn)[0];t_=idx[a_[e],b2[e]];u_=t_>=0
        R.append(e[u_]);Co.append(t_[u_]);Va.append(np.full(u_.sum(),-float(w)));kk=e[~u_];np.add.at(rhs,kk,w*F[a_[kk],b2[kk]])
    M=sparse.csr_matrix((np.concatenate(Va+[dg]),(np.concatenate(R+[np.arange(len(ii))]),np.concatenate(Co+[np.arange(len(ii))]))),shape=(len(ii),)*2)
    L=np.log(np.clip(F,.015,1));rhs=np.zeros((len(ii),3))
    for di,dj,w in((1,0,1),(-1,0,1),(0,1,av),(0,-1,av)):
        a_,b2=ii+di,jj+dj;inn=(a_>=0)&(a_<sh[0])&(b2>=0)&(b2<sh[1]);e=np.where(inn)[0];kk=e[idx[a_[e],b2[e]]<0];np.add.at(rhs,kk,w*L[a_[kk],b2[kk]])
    L[un]=np.stack([spsolve(M.tocsc(),rhs[:,k]) for k in range(3)],1)
    print(kind,sh,'known',round(float(kn.mean()),2));return L,lo,uv,ndimage.distance_transform_edt(~kn)*G
new={};cnt=0
for nd in g['nodes']:
    nm=nd.get('name','').split('__')
    if nm[0]=='hole':k=nm[1]
    elif nm[0]=='piece' and len(nm)>2 and nm[-1].startswith('wall'):k=nm[-1]
    else:continue
    if k not in planes:planes[k]=make(k)
    if planes[k] is None:continue
    L,lo,uv,Dk=planes[k]
    for pr in g['meshes'][nd['mesh']]['primitives']:
        X=acc(g,B,pr['attributes']['POSITION']).astype(float);T=acc(g,B,pr['attributes']['TEXCOORD_0']).astype(float);idx=acc(g,B,pr['indices']).reshape(-1,3)
        ii=g['textures'][g['materials'][pr['material']]['pbrMetallicRoughness']['baseColorTexture']['index']]['source'];im=np.asarray(Image.open(io.BytesIO(img_raw(g,B,ii))).convert('RGB'))/255.;h,w=im.shape[:2]
        pl=uv(X);M=np.linalg.lstsq(np.c_[T,np.ones(len(T))],pl,rcond=None)[0]
        st=max(1,round(G/(abs(M[0]).max()/w)));px=G/st if st>1 else abs(M[0]).max()/w
        yy,xx=np.mgrid[0:h,0:w];S=np.c_[((xx+.5)/w).ravel(),((yy+.5)/h).ravel(),np.ones(h*w)]@M;q=((S-lo)/G-.5).T
        tgt=np.stack([ndimage.map_coordinates(L[...,c],q,order=1,mode='nearest') for c in range(3)],-1).reshape(h,w,3)
        # where the patch is: its triangles' corners in the picture, grown a little
        mk=np.zeros((h,w));tc=T[idx];
        for bar in((1,0,0),(0,1,0),(0,0,1),(.33,.33,.34),(.5,.5,0),(0,.5,.5),(.5,0,.5)):
            z=sum(tc[:,j]*bar[j] for j in range(3));mk[np.clip((z[:,1]*h).astype(int),0,h-1),np.clip((z[:,0]*w).astype(int),0,w-1)]=1
        sg=.12/px;r_=max(1,int(.02/px));mk=ndimage.maximum_filter(mk,2*r_+1);l=np.log(np.clip(im,.015,1))
        lf=lambda z:ndimage.gaussian_filter(z,sg,truncate=2.5);low=np.stack([lf(l[...,c]*mk) for c in range(3)],-1)/np.maximum(lf(mk),1e-4)[...,None]
        gn=np.where(mk[...,None]>0,np.clip(tgt-low,-2.5,1.2),0);far=ndimage.distance_transform_edt(mk==0,return_indices=True)[1];gn=gn[far[0],far[1]]
        # along the scan's edge the fill is the surface's own colour there: no dark or light rim from the fill's old edge
        fd=np.exp(-(np.maximum(ndimage.map_coordinates(Dk,q,order=1,mode='nearest').reshape(h,w)-G,0)/.05)**2)[...,None]
        lev=(l+gn)*(1-fd)+np.where(mk[...,None]>0,tgt,l+gn)*fd
        o=np.clip(np.exp(lev),0,1);bf=io.BytesIO();Image.fromarray((o*255).astype(np.uint8)).save(bf,'JPEG',quality=90,subsampling=0);new[ii]=bf.getvalue();cnt+=1
save(go,g,B,new);print(cnt,'patches levelled')
