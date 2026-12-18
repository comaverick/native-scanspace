"""Wide pictures of a room drawn from its scan (points with the photo colours), with the triangle under every pixel."""
from common import *;from scipy import ndimage
SZ=800
def cloud(m,step=.006,seed=0):
    rng=np.random.default_rng(seed);k=np.maximum(1,rng.poisson(m.A/step**2));i=np.repeat(np.arange(len(m.A)),k).astype(np.int32);a=rng.random(len(i),np.float32);b=rng.random(len(i),np.float32);f=a+b>1;a[f],b[f]=1-a[f],1-b[f]
    w=np.stack([1-a-b,a,b],1);P=np.zeros((len(i),3),np.float32);uv=np.zeros((len(i),2),np.float32);col=np.full((len(i),3),128,np.uint8);t=m.T[:,4:]
    for c in range(3):v=m.V[t[i,c]];P+=w[:,c:c+1]*v[:,:3];uv+=w[:,c:c+1]*v[:,3:5]
    ch=m.T[i,0]
    for ci,k_ in enumerate(m.man):
        z=np.where(ch==ci)[0];p=m.W/'scan'/k_['textureFile']
        if not len(z) or not p.exists():continue
        im=Image.open(p).convert('RGB');im.thumbnail((810,1080));im=np.asarray(im);col[z]=im[np.clip((uv[z,1]*im.shape[0]).astype(int),0,im.shape[0]-1),np.clip((uv[z,0]*im.shape[1]).astype(int),0,im.shape[1]-1)]
    return P,col,i
def draw(m,cl,eye,fwd,fov=65,sz=SZ,near=.3):
    """points that face away are left out, so walls between the eye and the room vanish"""
    P,col,i=cl;fwd=fwd/np.linalg.norm(fwd);r=np.cross(fwd,[0,1,0]);r/=np.linalg.norm(r);u=np.cross(r,fwd);q=P-eye.astype(np.float32);w=q@fwd.astype(np.float32);face=(m.N[i]*q).sum(1)<0
    f=sz/2/np.tan(np.radians(fov/2));ok=(w>near)&face;q,w,ii,cc=q[ok],w[ok],i[ok],col[ok];x=(f*(q@r)/w+sz/2).astype(int);y=(sz/2-f*(q@u)/w).astype(int);k=(x>=0)&(x<sz)&(y>=0)&(y<sz);x,y,w,ii,cc=x[k],y[k],w[k],ii[k],cc[k]
    o=np.argsort(-w,kind='stable');T=np.full((sz,sz),-1);T[y[o],x[o]]=np.arange(len(o))[o];Z=np.full((sz,sz),np.inf);h=T>=0;Z[h]=w[T[h]]
    # a point behind a nearer surface shows through its gaps: take the nearest of the 5x5 round it where that is clearly nearer, and fill small gaps
    mn=ndimage.minimum_filter(Z,5);bad=~h|(Z>mn*1.04);gy,gx=ndimage.distance_transform_edt(bad,return_distances=False,return_indices=True);d=ndimage.distance_transform_edt(bad);T2=np.where(d<5,T[gy,gx],-1)
    h=T2>=0;img=np.full((sz,sz,3),200,np.uint8);img[h]=cc[T2[h]];tri=np.full((sz,sz),-1);tri[h]=ii[T2[h]];return img,tri
def cameras(m,fov=65):
    """eight directions, two heights, side steps along the room; stepped back so that about 3 m of room fills the picture"""
    P=m.poly;out=[];import cv2;d1=m.d;d2=m.n
    u=(P-m.a)@d1;v=(P-m.a)@d2;T=[m.a+x*d1+y*d2 for x in np.arange(u.min()+.8,u.max()-.3,1.4) for y in np.arange(v.min()+.7,v.max()-.3,1.4)];T=[t for t in T if cv2.pointPolygonTest(P.astype(np.float32),(float(t[0]),float(t[1])),False)>0]
    for t in T:
        for a in range(8):
            g=np.radians(a*45)
            h=np.cos(g)*d1+np.sin(g)*d2
            for pitch,dist in ((35,2.9),):
                e=np.radians(pitch);fw=np.array([h[0]*np.cos(e),-np.sin(e),h[1]*np.cos(e)]);tg=np.array([t[0],.6,t[1]]);out.append((tg-fw*dist,fw))
    return out
