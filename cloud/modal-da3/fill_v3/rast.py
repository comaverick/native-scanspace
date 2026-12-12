import os
import numpy as np,json,struct,glob,sys
from PIL import Image
S='C:/Users/maver/AppData/Local/Temp/claude/s/347666785159/scratchpad/';R='C:/Users/maver/OneDrive/Documents/capstone/hardware-native/.scan-debug/'
D=glob.glob(R+os.environ.get('SCANID','d84db7bd')+'*')[0];H=json.load(open(D+'/header.json'))
def load(p,man):
    b=open(p,'rb').read();_,_,nv,ni=struct.unpack('<4I',b[:16]);V=np.frombuffer(b,'<f4',nv*11,16).reshape(nv,11);I=np.frombuffer(b,'<u2',ni,16+nv*44).astype(int);K=np.full(ni//3,-1);I=I.copy()
    for k in man['keyframes']:
        a,n=k['indexOffset'],k['indexCount'];I[a:a+n]+=k['vertexOffset'] if I[a:a+n].max()<k['vertexCount'] else 0;tf=k.get('textureFile');K[a//3:(a+n)//3]=int(k['rawKfIndex']) if tf and 'kf_' in str(tf) and k.get('rawKfIndex') is not None else -1
    return V,I.reshape(-1,3),K
IM={}
def tex(i):
    if i not in IM:IM[i]=np.asarray(Image.open(f'{D}/kf_{i}.jpg').convert('RGB').resize((540,720)))
    return IM[i]
def render(m,eye,at,w=760,h=600,fov=58,mode='tex',cam=None,ss=1.6):
    V,I,K=m;P=V[:,:3].astype('f8');eye=np.array(eye,float)
    f=np.array(at,float)-eye;f/=np.linalg.norm(f);r=np.cross(f,[0,1,0]);r/=np.linalg.norm(r);u=np.cross(r,f);fl=h/2/np.tan(np.radians(fov/2))
    def pj(X):
        d=X-eye;z=d@f;return w/2+fl*(d@r)/z,h/2-fl*(d@u)/z,z
    x,y,z=pj(P);T=I;ok=(z[T]>.12).all(1);A=np.abs((x[T[:,1]]-x[T[:,0]])*(y[T[:,2]]-y[T[:,0]])-(x[T[:,2]]-x[T[:,0]])*(y[T[:,1]]-y[T[:,0]]))/2
    ok&=(x[T].max(1)>0)&(x[T].min(1)<w)&(y[T].max(1)>0)&(y[T].min(1)<h);n=np.where(ok,np.clip(A*ss*2.5+4,4,60000),0).astype(int);t=np.repeat(np.arange(len(T)),n);rng=np.random.default_rng(1);a=rng.random(len(t));b=rng.random(len(t));fl_=a+b>1;a[fl_]=1-a[fl_];b[fl_]=1-b[fl_];W=np.c_[1-a-b,a,b]
    tz=1/(W[:,0]/z[T[t,0]]+W[:,1]/z[T[t,1]]+W[:,2]/z[T[t,2]]);sx=sum(W[:,i]*x[T[t,i]] for i in range(3));sy=sum(W[:,i]*y[T[t,i]] for i in range(3));B=np.c_[[W[:,i]*tz/z[T[t,i]] for i in range(3)]].T
    g=(sx>=0)&(sx<w)&(sy>=0)&(sy<h);t,tz,B=t[g],tz[g],B[g];p=sy[g].astype(int)*w+sx[g].astype(int);o=np.lexsort((tz,p));fi=np.r_[True,p[o][1:]!=p[o][:-1]];s=o[fi];t,tz,B,p=t[s],tz[s],B[s],p[s]
    out=np.full((h*w,3),(255,0,255),'u1')
    if mode=='depth':q=np.zeros(h*w,'f4');q[p]=tz;return q.reshape(h,w)
    if mode=='tex':
        uv=(V[T[t]][:,:,3:5]*B[:,:,None]).sum(1);col=np.clip((V[T[t]][:,:,8:11]*B[:,:,None]).sum(1),0,2);c=np.clip(col*255,0,255)
        for k in np.unique(K[t]):
            if k<0:continue
            m_=K[t]==k;im=tex(k);c[m_]=np.clip(im[np.clip((uv[m_,1]*im.shape[0]).astype(int),0,im.shape[0]-1),np.clip((uv[m_,0]*im.shape[1]).astype(int),0,im.shape[1]-1)]*(col[m_] if col[m_].mean()>.5 else 1),0,255)
        out[p]=c
    else:
        e1=P[T[t,1]]-P[T[t,0]];e2=P[T[t,2]]-P[T[t,0]];nn=np.cross(e1,e2);nn/=np.linalg.norm(nn,axis=1,keepdims=True)+1e-9;l=np.array([.4,.8,.45]);l/=np.linalg.norm(l);sh=.35+.4*np.abs(nn@l)+.25*np.abs(nn@f);out[p]=(sh[:,None]*[235,232,225]).clip(0,255)
    return out.reshape(h,w,3)
