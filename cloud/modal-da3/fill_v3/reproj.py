# Real pixels first: re-project every keyframe photo onto each room plane, keep texels whose camera depth matches
# the plane (seen directly, not blocked by furniture). Writes {name}_seen.png (rgb) and {name}_seenmask.png.
import os,sys,json,numpy as np
os.environ.setdefault('SCANID','47b2e7d6')
sys.path.insert(0,os.path.dirname(__file__))
import rast
from PIL import Image
D=rast.D;man=json.load(open(D+'/da3/room-preview.json'));ceil=man['ceiling_height_m']
V,I,K=rast.load(D+'/da3/mesh.bin',man['metadata']['scanMesh'])
HF=sys.argv[1];OUT=sys.argv[2];PX=200
OBJ=json.load(open(sys.argv[3]))['objects']
planes=json.load(open(HF+'/planes.json'))
P=V[:,:3].astype('f8');T=I
poly=np.array([[p['x'],p['z']] for p in man['metadata']['floorPolygon']]);sgn=1 if sum(poly[i,0]*poly[(i+1)%len(poly),1]-poly[(i+1)%len(poly),0]*poly[i,1] for i in range(len(poly)))>0 else -1
ZW,ZH=270,360
cams={}
for k in np.unique(K[K>=0]):
    t=np.where(K==k)[0];vi=np.unique(T[t]);X=P[vi];uv=V[vi,3:5].astype('f8')
    if len(vi)<50:continue
    # DLT: uv ~ P X (normalised)
    mu=X.mean(0);s=np.sqrt(2)/np.linalg.norm(X-mu,axis=1).mean();Xn=np.c_[(X-mu)*s,np.ones(len(X))]
    A=np.zeros((2*len(X),12));A[0::2,0:4]=Xn;A[0::2,8:12]=-uv[:,:1]*Xn;A[1::2,4:8]=Xn;A[1::2,8:12]=-uv[:,1:2]*Xn
    M=np.linalg.svd(A,full_matrices=False)[2][-1].reshape(3,4)
    Tn=np.eye(4);Tn[:3,:3]*=s;Tn[:3,3]=-mu*s;M=M@Tn
    w=np.c_[X,np.ones(len(X))]@M[2]
    if np.median(w)<0:M=-M;w=-w
    M/=np.linalg.norm(M[2,:3]);  # w is now metric depth along the view axis
    q=np.c_[X,np.ones(len(X))]@M.T;err=np.abs(q[:,:2]/q[:,2:]-uv).max(1)
    cams[int(k)]=M
    print('kf',k,'pts',len(vi),'reproj err px p90',round(float(np.percentile(err,90)*1080),2))
def project(M,X):
    q=np.c_[X,np.ones(len(X))]@M.T;return q[:,0]/q[:,2],q[:,1]/q[:,2],q[:,2]
# z-buffer of the full mesh per camera
A2=None
zb={}
rng=np.random.default_rng(1)
tri_area=np.linalg.norm(np.cross(P[T[:,1]]-P[T[:,0]],P[T[:,2]]-P[T[:,0]]),axis=1)/2
n=np.clip(tri_area*40000,3,400).astype(int);ti=np.repeat(np.arange(len(T)),n);a=rng.random(len(ti));b=rng.random(len(ti));f=a+b>1;a[f]=1-a[f];b[f]=1-b[f]
S=P[T[ti,0]]*(1-a-b)[:,None]+P[T[ti,1]]*a[:,None]+P[T[ti,2]]*b[:,None]
for k,M in cams.items():
    u,v,w=project(M,S);g=(w>0.05)&(u>=0)&(u<1)&(v>=0)&(v<1)
    pix=(v[g]*ZH).astype(int)*ZW+(u[g]*ZW).astype(int);z=np.full(ZW*ZH,np.inf);np.minimum.at(z,pix,w[g]);z=z.reshape(ZH,ZW)
    for _ in range(2):
        zp=np.pad(z,1,constant_values=np.inf);nb=np.min([zp[1+dy:1+dy+ZH,1+dx:1+dx+ZW] for dy in(-1,0,1) for dx in(-1,0,1)],0);z=np.where(np.isfinite(z),z,nb)
    zb[k]=z
print('zbuffers',len(zb))
IMG={}
def img(k):
    if k not in IMG:IMG[k]=np.asarray(Image.open(f'{D}/kf_{k}.jpg').convert('RGB')).astype('f4')
    return IMG[k]
for pl in planes:
    nm=pl['name'];im=Image.open(f'{HF}/{nm}.png');W_,H_=im.size
    gx,gy=np.meshgrid((np.arange(W_)+.5)/PX,(H_-1-np.arange(H_)+.5)/PX);gx=gx.ravel();gy=gy.ravel()
    if nm.startswith('wall'):
        a_=np.array(pl['a']);b_=np.array(pl['b']);d=(b_-a_)/np.linalg.norm(b_-a_);nn=np.array([-d[1],d[0]])*sgn;off=pl['offset']
        X=np.c_[a_[0]+d[0]*gx+nn[0]*off,gy,a_[1]+d[1]*gx+nn[1]*off];Nrm=np.array([nn[0],0,nn[1]])
    else:
        mn=np.array(pl['min']);mx=np.array(pl['max']);y=0.0 if nm=='floor' else ceil
        X=np.c_[gx+mn[0],np.full(len(gx),y),mx[1]-gy];Nrm=np.array([0,1.0 if nm=='floor' else -1.0,0])
    acc=np.zeros((len(gx),3));wsum=np.zeros(len(gx));best=np.zeros(len(gx))
    for k,M in cams.items():
        u,v,w=project(M,X);g=(w>0.1)&(u>=0.01)&(u<0.99)&(v>=0.01)&(v<0.99)
        if not g.any():continue
        idx=np.where(g)[0];zz=zb[k][(v[idx]*ZH).astype(int),(u[idx]*ZW).astype(int)]
        # camera centre from M: null space
        C=np.linalg.svd(M)[2][-1];C=C[:3]/C[3];ray=X[idx]-C;dist=np.linalg.norm(ray,axis=1);cos=np.abs(ray@Nrm)/dist
        ok=np.isfinite(zz)&(np.abs(w[idx]-zz)<0.05+0.02*w[idx])&(cos>0.3)
        # a ray through any piece's box (5 cm wider) is blocked, even where the piece's mesh has gaps
        for o in OBJ:
            if not ok.any():break
            c_,s_=np.cos(o['origin']['rotation']),np.sin(o['origin']['rotation']);hw,hd,hh=o['dims']['width']/2+0.05,o['dims']['depth']/2+0.05,o['dims']['height']+0.05
            def loc(Q):
                dx,dz=Q[...,0]-o['origin']['x'],Q[...,2]-o['origin']['z'];return np.stack([dx*c_-dz*s_,Q[...,1],dx*s_+dz*c_],-1)
            o0=loc(C[None,:])[0];e=loc(X[idx])-o0
            with np.errstate(divide='ignore',invalid='ignore'):
                lo=np.array([-hw,-0.05,-hd]);hi=np.array([hw,hh,hd])
                t1=(lo-o0)/e;t2=(hi-o0)/e;tn=np.nanmax(np.minimum(t1,t2),1);tf=np.nanmin(np.maximum(t1,t2),1)
            ok&=~((tn<tf)&(tf>0)&(tn<0.98))
        idx=idx[ok];
        if not len(idx):continue
        wt=(cos[ok]/dist[ok])**4;im_=img(k);col=im_[np.clip((v[idx]*im_.shape[0]).astype(int),0,im_.shape[0]-1),np.clip((u[idx]*im_.shape[1]).astype(int),0,im_.shape[1]-1)]
        acc[idx]+=col*wt[:,None];wsum[idx]+=wt
    seen=wsum>0;out=(acc/np.maximum(wsum,1e-12)[:,None]).reshape(H_,W_,3)
    Image.fromarray(out.clip(0,255).astype('u1')).save(f'{OUT}/{nm}_seen.png');Image.fromarray((seen.reshape(H_,W_)*255).astype('u1')).save(f'{OUT}/{nm}_seenmask.png')
    hole=np.asarray(Image.open(f'{HF}/{nm}_hole.png'))>0
    print(nm,'hole',round(hole.mean(),3),'seen in hole',round((seen.reshape(H_,W_)&hole).sum()/max(1,hole.sum()),3))
