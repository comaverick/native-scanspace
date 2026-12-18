"""After the solid models are made. For any room:
 LEFTOVER  scanned parts a solid model lost (thin bars, a top board, a lamp) are drawn with it, as scanned ("extra")
 GATE      a solid model that does not look like its scan (much of the scan lost, or much surface where the photos saw none)
           is not used: that piece stays as scanned
usage: fit_check.py <stage2 dir> <pieces.json used> <rebuilt dir> <regroup.json in> <regroup.json out> <pieces list out>"""
import sys;from pathlib import Path;sys.path.insert(0,str(Path(__file__).parent))
from lib import *;from glbio import *
from scipy.spatial import cKDTree
from scipy import ndimage
W,pj,rb,gi,go,lo_=sys.argv[1:7];s=Scan(W);info=json.load(open(pj));g=json.load(open(gi));L=json.load(open(f'{rb}/pieces.json'));use=[];poly=[np.array([v['x'],v['z']]) for v in json.load(open(f'{W}/scan/room-preview.json'))['metadata']['floorPolygon']];rng=np.random.default_rng(0)
LOST=.045; MIN_AREA=.004      # further than this from the model is lost (more than the model's own rounding, 2 cells); bits over 40 cm2
for p in info['pieces']:
    e=next((x for x in L if x['id']==p['id']),None)
    if not e:continue
    G,B=load(f"{rb}/{e['file']}");S=[];A_=0
    for nd in G['meshes']:
        for pr in nd['primitives']:
            X=acc(G,B,pr['attributes']['POSITION']).astype(float);Q=X[acc(G,B,pr['indices']).reshape(-1,3).astype(int)];a=np.linalg.norm(np.cross(Q[:,1]-Q[:,0],Q[:,2]-Q[:,0]),axis=1)/2;A_+=a.sum()
            m=rng.poisson(a/.0001);i=np.repeat(np.arange(len(Q)),m);r1,r2=np.sqrt(rng.random(len(i))),rng.random(len(i));S.append((1-r1)[:,None]*Q[i,0]+(r1*(1-r2))[:,None]*Q[i,1]+(r1*r2)[:,None]*Q[i,2])
    S=np.concatenate(S);o=p['scanOrigin'];t=o.get('rotation',0) or 0
    S=np.stack([S[:,0]*np.cos(t)+S[:,2]*np.sin(t)+o['x'],S[:,1],-S[:,0]*np.sin(t)+S[:,2]*np.cos(t)+o['z']],1)
    T=np.array(p['tris']);X=s.tri(T);c=X.mean(1);a=np.linalg.norm(np.cross(X[:,1]-X[:,0],X[:,2]-X[:,0]),axis=1)/2;d=cKDTree(S).query(c)[0]
    lost=d>LOST;q=np.floor(c/.05).astype(int);q-=q.min(0);M=np.zeros(q.max(0)+1);np.add.at(M,tuple(q[lost].T),a[lost]);lab,n=ndimage.label(M>0,np.ones((3,3,3)));big=np.r_[False,ndimage.sum(M,lab,range(1,n+1))>=MIN_AREA] if n else np.zeros(1,bool)
    k=lost&big[lab[tuple(q.T)]]
    # against a wall every lost bit comes back: without it there is a hole in the wall
    off=np.full(len(c),9.)
    for i in range(len(poly)):u,v=poly[i],poly[(i+1)%len(poly)];h=v-u;f=np.clip(((c[:,[0,2]]-u)@h)/(h@h),0,1);off=np.minimum(off,np.linalg.norm(c[:,[0,2]]-u-f[:,None]*h,axis=1))
    k|=lost&(off<.12);share=a[lost].sum()/a.sum();far=(cKDTree(c).query(S)[0]>.12).mean()
    ok=share<.35;p_=g['pieces'][p['id']];p_['extra']=T[k].tolist() if ok else []
    print(f"{p['id']:20s} scan lost {share:.2f}  drawn back {a[k].sum()/a.sum():.2f} ({k.sum()} tris)  model away from scan {far:.2f}  {'' if ok else 'STAYS AS SCANNED'}")
    if ok:use.append(e)
json.dump(g,open(go,'w'));json.dump(use,open(lo_,'w'))
