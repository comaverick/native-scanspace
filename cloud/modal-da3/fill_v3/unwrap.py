# Unwrap each wall, the floor and the ceiling of a scan into a flat photo texture (2 px per cm) with a hole mask.
import os,sys,json,numpy as np
os.environ.setdefault('SCANID','47b2e7d6')
sys.path.insert(0,os.path.dirname(__file__))
import rast
from PIL import Image
D=rast.D;man=json.load(open(D+'/da3/room-preview.json'));ceil=man['ceiling_height_m']
V,I,K=rast.load(D+'/da3/mesh.bin',man['metadata']['scanMesh'])
J=json.load(open(sys.argv[1]));OUT=sys.argv[2];os.makedirs(OUT,exist_ok=True)
PX=200 # px per metre
piece=np.zeros(len(I),bool)
for g in J['pieces']:piece[g]=True
under=np.zeros(len(I),bool)
for g in J['under']:under[g]=True
P=V[:,:3].astype('f8');T=I;C=P[T].mean(1);N=np.cross(P[T[:,1]]-P[T[:,0]],P[T[:,2]]-P[T[:,0]]);A=np.linalg.norm(N,axis=1)/2;N/=np.linalg.norm(N,axis=1,keepdims=True)+1e-12
poly=np.array([[p['x'],p['z']] for p in man['metadata']['floorPolygon']]);sgn=1 if sum(poly[i,0]*poly[(i+1)%len(poly),1]-poly[(i+1)%len(poly),0]*poly[i,1] for i in range(len(poly)))>0 else -1
def colours(tsel,Wt):
    # sample texture colour at barycentric points Wt of triangles tsel
    uv=(V[T[tsel]][:,:,3:5]*Wt[:,:,None]).sum(1);out=np.zeros((len(tsel),3))
    for k in np.unique(K[tsel]):
        if k<0:continue
        m=K[tsel]==k;im=rast.tex(k);out[m]=im[np.clip((uv[m,1]*im.shape[0]).astype(int),0,im.shape[0]-1),np.clip((uv[m,0]*im.shape[1]).astype(int),0,im.shape[1]-1)]
    return out
def unwrap(name,sel,to2d,w,h,inside=None,extra=None):
    t=np.where(sel&(K>=0))[0];U=to2d(P)  # (n,2) metres in plane
    x=U[:,0]*PX;y=U[:,1]*PX;tt=T[t];a2=np.abs((x[tt[:,1]]-x[tt[:,0]])*(y[tt[:,2]]-y[tt[:,0]])-(x[tt[:,2]]-x[tt[:,0]])*(y[tt[:,1]]-y[tt[:,0]]))/2
    n=np.clip(a2*8+8,8,80000).astype(int);ti=np.repeat(np.arange(len(t)),n);rng=np.random.default_rng(0);a=rng.random(len(ti));b=rng.random(len(ti));f=a+b>1;a[f]=1-a[f];b[f]=1-b[f];Wt=np.c_[1-a-b,a,b]
    sx=(Wt*x[tt[ti]]).sum(1);sy=(Wt*y[tt[ti]]).sum(1);col=colours(t[ti],Wt);W_,H_=int(w*PX),int(h*PX)
    g=(sx>=0)&(sx<W_)&(sy>=0)&(sy<H_);pix=(H_-1-sy[g].astype(int))*W_+sx[g].astype(int)
    acc=np.zeros((W_*H_,3));cnt=np.zeros(W_*H_);np.add.at(acc,pix,col[g]);np.add.at(cnt,pix,1)
    img=(acc/np.maximum(cnt,1)[:,None]).reshape(H_,W_,3);hole=(cnt==0).reshape(H_,W_)
    gx,gy=np.meshgrid((np.arange(W_)+.5)/PX,(H_-1-np.arange(H_)+.5)/PX)
    if inside is not None:
        ins=inside(gx,gy);hole|=~ins;Image.fromarray((ins*255).astype('u1')).save(f'{OUT}/{name}_inside.png')
    if extra is not None:hole|=extra(gx,gy)
    Image.fromarray(img.clip(0,255).astype('u1')).save(f'{OUT}/{name}.png');Image.fromarray((hole*255).astype('u1')).save(f'{OUT}/{name}_hole.png')
    return dict(name=name,w=w,h=h,holeShare=float(hole.mean()))
info=[]
DIL=0.06
def corners(o,m):
    c,s_=np.cos(o['origin']['rotation']),np.sin(o['origin']['rotation']);hw=o['dims']['width']/2+m;hd=o['dims']['depth']/2+m;ox,oz=o['origin']['x'],o['origin']['z']
    return [(ox+u*c+v*s_,oz-u*s_+v*c) for u,v in [(-hw,-hd),(hw,-hd),(hw,hd),(-hw,hd)]]
shell=~piece&~under
for i in range(len(poly)):
    a,b=poly[i],poly[(i+1)%len(poly)];L=np.linalg.norm(b-a);d=(b-a)/L;n=np.array([-d[1],d[0]])*sgn
    dist=(C[:,0]-a[0])*n[0]+(C[:,2]-a[1])*n[1];al=(C[:,0]-a[0])*d[0]+(C[:,2]-a[1])*d[1]
    par=(np.abs(N[:,1])<0.5)&(np.abs(N[:,0]*n[0]+N[:,2]*n[1])>0.7)&(al>-0.05)&(al<L+0.05)
    off=np.median(dist[par&(dist>-0.3)&(dist<0.6)]) if (par&(dist>-0.3)&(dist<0.6)).any() else 0
    par2=(np.abs(N[:,1])<0.5)&(np.abs(N[:,0]*n[0]+N[:,2]*n[1])>0.75)&(al>-0.05)&(al<L+0.05)
    # behind pieces only what lies on the wall itself (4 cm), elsewhere the usual 10 cm band
    sel=(shell&par2&(np.abs(dist-off)<0.10))|(under&par2&(np.abs(dist-off)<0.04))
    def shadow(gx,gy,a=a,d=d,n=n,off=off,L=L):
        # Behind each piece near this wall, up to the piece's real height column by column (not its box)
        m=np.zeros(gx.shape,bool);BIN=0.05;nb=int(L/BIN)+2
        for oi,o in enumerate(J['objects']):
            cs=corners(o,0);dd=[(x-a[0])*n[0]+(z-a[1])*n[1]-off for x,z in cs]
            if min(dd)>0.35:continue
            t=np.array(J['pieces'][oi],int)
            if not len(t):continue
            c=C[t];u=(c[:,0]-a[0])*d[0]+(c[:,2]-a[1])*d[1];h=P[T[t]][:,:,1].max(1)
            prof=np.full(nb,-1.0);bi=np.clip((u/BIN).astype(int),0,nb-1);np.maximum.at(prof,bi,h)
            r=int(np.ceil(DIL/BIN));pp=np.pad(prof,r,constant_values=-1);prof=np.max([pp[k:k+nb] for k in range(2*r+1)],0)
            top=np.where(prof>=0,prof+DIL,-1)
            m|=gy<top[np.clip((gx/BIN).astype(int),0,nb-1)]
        return m
    # wider context (25 cm, any surface facing the room) for the colour around holes only, never shown as real pixels
    ctx=unwrap(f'wall{i}_ctx',(shell|under)&par2&(np.abs(dist-off)<0.25),lambda Q:np.c_[(Q[:,0]-a[0])*d[0]+(Q[:,2]-a[1])*d[1],Q[:,1]],L,ceil,extra=None)
    info.append(unwrap(f'wall{i}',sel,lambda Q:np.c_[(Q[:,0]-a[0])*d[0]+(Q[:,2]-a[1])*d[1],Q[:,1]],L,ceil,extra=None)|dict(a=a.tolist(),b=b.tolist(),offset=float(off)))
mn=poly.min(0);mx=poly.max(0)
Q=np.c_[poly[:,0]-mn[0],mx[1]-poly[:,1]]
def ins(gx,gy):
    r=np.zeros(gx.shape,bool)
    for i in range(len(Q)):
        (x1,y1),(x2,y2)=Q[i],Q[(i+1)%len(Q)];c=((y1>gy)!=(y2>gy))&(gx<(x2-x1)*(gy-y1)/(y2-y1+1e-12)+x1);r^=c
    return r
def feet(gx,gy):
    x=gx+mn[0];z=mx[1]-gy;m=np.zeros(gx.shape,bool)
    for o in J['objects']:
        c,s_=np.cos(o['origin']['rotation']),np.sin(o['origin']['rotation']);dx=x-o['origin']['x'];dz=z-o['origin']['z']
        u=dx*c-dz*s_;v=dx*s_+dz*c;m|=(np.abs(u)<o['dims']['width']/2+DIL)&(np.abs(v)<o['dims']['depth']/2+DIL)
    return m
info.append(unwrap('floor',(shell|under)&(C[:,1]<0.04)&(N[:,1]>0.9),lambda Q:np.c_[Q[:,0]-mn[0],mx[1]-Q[:,2]],mx[0]-mn[0],mx[1]-mn[1],ins,extra=feet)|dict(min=mn.tolist(),max=mx.tolist()))
info.append(unwrap('ceiling',(C[:,1]>ceil-0.15)&(N[:,1]<-0.8),lambda Q:np.c_[Q[:,0]-mn[0],mx[1]-Q[:,2]],mx[0]-mn[0],mx[1]-mn[1],ins)|dict(min=mn.tolist(),max=mx.tolist()))
json.dump(info,open(f'{OUT}/planes.json','w'),indent=1);print(json.dumps([(i['name'],round(i['holeShare'],3)) for i in info]))
