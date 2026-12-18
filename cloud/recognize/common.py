"""Shared (cloud copy of the laptop study in .scan-debug/_depthfix/seg): a scan's mesh with colours, in the room's own frame (u along the first long wall, w into the room, h up)."""
import pickle,sys,json,struct,numpy as np
from pathlib import Path
from PIL import Image
class Mesh:
    def __init__(s,W,pieces='pieces_r.json'):
        W=s.W=Path(W);s.info=json.load(open(W/pieces));b=open(W/'scan/mesh.bin','rb').read();_,ver,nv,ni=struct.unpack('<4I',b[:16]);f=11 if ver==2 else 8
        s.V=np.frombuffer(b,np.float32,nv*f,16).reshape(nv,f);I=np.frombuffer(b,np.uint16,ni,16+nv*f*4).astype(int)
        r=json.load(open(W/'scan/room-preview.json'))['metadata'];s.man=r['scanMesh']['keyframes'];s.poly=np.array([[p['x'],p['z']] for p in r['floorPolygon']])
        T=[];s.key=[]
        for ci,k in enumerate(s.man):
            t=I[k['indexOffset']:k['indexOffset']+k['indexCount']].reshape(-1,3);T.append(np.c_[np.full(len(t),ci),t,t+k['vertexOffset']])
        s.T=np.concatenate(T);s.X=s.V[s.T[:,4:]][...,:3].astype(float);s.c=s.X.mean(1)
        n=np.cross(s.X[:,1]-s.X[:,0],s.X[:,2]-s.X[:,0]);a=np.linalg.norm(n,axis=1);s.A=a/2;s.N=n/(a[:,None]+1e-12)
        L=[np.linalg.norm(s.poly[(i+1)%len(s.poly)]-s.poly[i]) for i in range(len(s.poly))];i=0 if L[0]>=L[1] else 1
        s.a=s.poly[i];d=s.poly[(i+1)%len(s.poly)]-s.a;s.d=d/np.linalg.norm(d);s.n=np.array([-s.d[1],s.d[0]]);s.n*=np.sign((s.poly.mean(0)-s.a)@s.n)
        s.idx={tuple(t):j for j,t in enumerate(s.T[:,:4].tolist())}
    def room(s,P):q=P[...,[0,2]]-s.a;return np.stack([q@s.d,q@s.n,P[...,1]],-1)
    def labels(s,pieces=None):
        l=np.full(len(s.T),-1)
        for n,p in enumerate(pieces or s.info['pieces']):
            j=[s.idx[tuple(t)] for t in p['tris'] if tuple(t) in s.idx];l[j]=n
        return l
    def colours(s):
        C=np.full((len(s.T),3),128,np.uint8);uv=s.V[s.T[:,4:]][...,3:5].mean(1)
        for ci,k in enumerate(s.man):
            m=s.T[:,0]==ci
            if not m.any() or not (s.W/'scan'/k['textureFile']).exists():continue
            im=Image.open(s.W/'scan'/k['textureFile']).convert('RGB');im.thumbnail((540,720));im=np.asarray(im);q=uv[m];C[m]=im[np.clip((q[:,1]*im.shape[0]).astype(int),0,im.shape[0]-1),np.clip((q[:,0]*im.shape[1]).astype(int),0,im.shape[1]-1)]
        return C
