"""Pieces cut again by rules that hold for any room (no ids, no places):
 1 ONE SPOT  two pieces that stand on mostly the same floor spot are one thing (cut in two by mistake) -> joined
 2 TABLE     a wide flat top at table height is a table: the top, what is on it and its legs are one piece; what stands in
             front of it or pushed partly under it, joined to the floor by itself, is another (a chair)
 6 CHAIN     a piece much longer than furniture, or whose outline is mostly empty floor, is several things strung together by
             scraps: cut at the thin necks between the bodies that stand on the floor
 3 FLOOR     flat bits lying on the floor are floor, not furniture
 4 OPEN      a piece whose scan fills little of its own box keeps its scanned shape (never made a solid block)
    (5, off: it opened holes in the walls of the bedroom scan)
 5 SCRAPS    bits of wall hidden with a piece, standing clear of the wall and inside the piece's box, are the piece's own
             torn copies: not drawn once its solid model stands there
usage: recut.py <stage2 dir> <out pieces.json> <out regroup.json> [rules, e.g. 123456]"""
import sys;from pathlib import Path;sys.path.insert(0,str(Path(__file__).parent))
from lib import *
from scipy import ndimage
from scipy.spatial import cKDTree
W,op,og=sys.argv[1:4];RULES=sys.argv[4] if len(sys.argv)>4 else '12346'
s=Scan(W);info=s.info;PC=[dict(p) for p in info['pieces']]
# sizes of real furniture, not of this room
SAME_SPOT=.7                      # share of the smaller footprint two pieces must share to be one thing
TABLE_H=(.55,1.0);TABLE_MIN=.25   # table and desk tops: 55-100 cm high, at least a quarter of a square metre
TOP_T=.05                         # a top's scan spreads about this much up and down
CHAIR_MIN=(.35,.5)                # a thing of its own in front of a table: 35 cm wide, 50 cm high
VOX=.03                           # grid for who touches whom (a little over the mesh's own 2 cm)
def rect(P2):                     # smallest-area rectangle round points, ignoring the outermost 1%
    best=None
    for a in np.arange(0,np.pi/2,np.pi/180):
        u=P2@[np.cos(a),-np.sin(a)];v=P2@[np.sin(a),np.cos(a)];u0,u1=np.percentile(u,[.5,99.5]);v0,v1=np.percentile(v,[.5,99.5]);A=(u1-u0)*(v1-v0)
        if best is None or A<best[0]:best=(A,a,u0,u1,v0,v1)
    return best
def loc(X,a):return np.stack([X[...,0]*np.cos(a)-X[...,-1]*np.sin(a),X[...,0]*np.sin(a)+X[...,-1]*np.cos(a)],-1)
def areas(X):
    n=np.cross(X[:,1]-X[:,0],X[:,2]-X[:,0]);A=np.linalg.norm(n,axis=1);return A/2,np.abs(n[:,1])/(A+1e-12)
def box(p):
    o,d=p['scanOrigin'],p['dimensions'];return o['x'],o['z'],o.get('rotation',0) or 0,d['width'],d['depth']
def share(p,q):
    A,B=box(p),box(q);n=60;g=(np.arange(n)+.5)/n-.5;u,v=np.meshgrid(g*A[3],g*A[4]);x=u*np.cos(A[2])+v*np.sin(A[2])+A[0]-B[0];z=-u*np.sin(A[2])+v*np.cos(A[2])+A[1]-B[1]
    l=loc(np.stack([x,z],-1),B[2]);return ((abs(l[...,0])<B[3]/2)&(abs(l[...,1])<B[4]/2)).mean()*A[3]*A[4]/min(A[3]*A[4],B[3]*B[4])
def rebox(p,T,keep_rot=None):
    X=s.tri(T).reshape(-1,3);sub=X[::max(1,len(X)//6000)]
    a=keep_rot if keep_rot is not None else rect(sub[:,[0,2]])[1];l=loc(X[:,[0,2]],a);x0,x1=np.percentile(l[:,0],[.3,99.7]);z0,z1=np.percentile(l[:,1],[.3,99.7]);cx,cz=(x0+x1)/2,(z0+z1)/2
    return {**p,'tris':T.tolist(),'scanOrigin':{**p['scanOrigin'],'rotation':float(a),'x':float(cx*np.cos(a)+cz*np.sin(a)),'z':float(-cx*np.sin(a)+cz*np.cos(a))},
            'dimensions':{**p['dimensions'],'width':float(x1-x0),'depth':float(z1-z0),'height':float(np.percentile(X[:,1],99.8))}}
def touching(p,q):
    a=s.tri(p['tris']).mean(1);b=s.tri(q['tris']).mean(1);return (cKDTree(a).query(b,distance_upper_bound=.05)[0]<.05).sum()>=20
def table_top(X):
    """height and footprint of the widest flat top at table height, or None"""
    A,up=areas(X);c=X.mean(1);f=(up>.85)&(c[:,1]>TABLE_H[0]-TOP_T)&(c[:,1]<TABLE_H[1]+TOP_T)
    if A[f].sum()<TABLE_MIN*.6:return None
    h=np.arange(TABLE_H[0],TABLE_H[1]+.01,.01);ar=np.array([A[f&(abs(c[:,1]-y)<TOP_T)].sum() for y in h]);y=h[ar.argmax()];g=f&(abs(c[:,1]-y)<TOP_T)
    q=np.floor(c[g][:,[0,2]]/.04).astype(int);lo=q.min(0)-4;M=np.zeros(q.max(0)-lo+5,bool);M[tuple((q-lo).T)]=1
    M=ndimage.binary_closing(M,iterations=3);M=ndimage.binary_opening(M,np.ones((4,4)));lab,n=ndimage.label(M)
    if not n:return None
    k=np.bincount(lab.ravel())[1:].argmax()+1;m=lab==k
    if m.sum()*.0016<TABLE_MIN:return None
    R=rect((np.argwhere(m)+lo+.5)*.04);fill=m.sum()*.0016/R[0]
    if min(R[3]-R[2],R[5]-R[4])<.3 or fill<.5:return None
    return y,R
def cut_table(T):
    X=s.tri(T);t=table_top(X)
    if t is None:return None
    y,R=t;c=X.mean(1);l=loc(c[:,[0,2]],R[1]);m=.04
    out=np.maximum(np.maximum(R[2]-l[:,0],l[:,0]-R[3]),np.maximum(R[4]-l[:,1],l[:,1]-R[5]))      # metres outside the top's outline
    q=np.floor(c/VOX).astype(int);lo=q.min(0)-1;q-=lo;sh=q.max(0)+2;key=np.ravel_multi_index(q.T,sh);cells,inv=np.unique(key,return_inverse=True)
    C=np.stack(np.unravel_index(cells,sh),1);n=len(C);mean=lambda v:np.bincount(inv,v)/np.bincount(inv)
    o=mean(out);h=mean(c[:,1]);lx,lz=mean(l[:,0]),mean(l[:,1])
    owner=np.zeros(n,int)                                           # 1 table, 2 something else
    owner[(o<m)&(h>y-.08)]=1
    # legs: upright columns from near the floor up to the top, at its rim
    col=np.ravel_multi_index(C[:,[0,2]].T,(sh[0],sh[2]));cu,ci=np.unique(col,return_inverse=True);rim=(o>-.10)&(o<m)&(h<y-.08)
    H=int(y/VOX);have=np.zeros((len(cu),H+3),bool);have[ci[rim],np.clip((h[rim]/VOX).astype(int),0,H+2)]=1
    leg=have[:,:H].mean(1)>.6;owner[rim&leg[ci]]=1
    owner[(o>m)]=2
    # on the top's far side (a wall side) nothing can stand in front: such overhang is the table's own
    nb=[d for d in np.ndindex(3,3,3) if d!=(1,1,1)];idx=dict(zip(cells.tolist(),range(n)))
    def near(i):
        for d in nb:
            k=C[i]+np.array(d)-1
            if (k>=0).all() and (k<sh).all():
                j=idx.get(int(np.ravel_multi_index(k,sh)))
                if j is not None:yield j
    N=[list(near(i)) for i in range(n)]
    # a thing of its own outside the outline: one connected mass, reaching down to the floor, as big as a chair
    seen=np.zeros(n,bool);own=np.zeros(n,bool)
    for i in np.where(owner==2)[0]:
        if seen[i]:continue
        st=[i];seen[i]=1;mem=[]
        while st:
            a=st.pop();mem.append(a)
            for b in N[a]:
                if owner[b]==2 and not seen[b]:seen[b]=1;st.append(b)
        mem=np.array(mem);w=max(np.ptp(lx[mem]),np.ptp(lz[mem]))+VOX
        if w>=CHAIR_MIN[0] and h[mem].max()-h[mem].min()>=CHAIR_MIN[1]:own[mem]=1
    if not own.any():return None
    owner[(owner==2)&~own]=0
    fr=[np.where(owner==1)[0].tolist(),np.where(owner==2)[0].tolist()]
    while fr[0] or fr[1]:
        nx=[[],[]]
        for k in(1,0):                                              # what hangs together with the thing in front goes first with it
            for a in fr[k]:
                for b in N[a]:
                    if owner[b]==0:owner[b]=k+1;nx[k].append(b)
        fr=nx
    if (owner==0).any():
        kn=owner>0;owner[~kn]=owner[kn][cKDTree(C[kn]).query(C[~kn])[1]]
    tr=owner[inv]==1
    if tr.sum()<100 or (~tr).sum()<100 or c[~tr,1].min()>.25:return None      # (it has to reach the floor)
    # the thing in front is smaller than the table: one whose own box covers half the top goes round it (a bed's frame
    # round its mattress, a shelf's other boards) and is part of the same thing
    V=s.tri(T[~tr]).reshape(-1,3)[:,[0,2]];a=rect(V[::max(1,len(V)//6000)])[1];lv=loc(V,a);b0,b1=np.percentile(lv,[.5,99.5],axis=0)
    u,v=np.meshgrid(np.linspace(R[2],R[3],40),np.linspace(R[4],R[5],40));ca,sa=np.cos(R[1]),np.sin(R[1]);lt=loc(np.stack([u*ca+v*sa,-u*sa+v*ca],-1),a)
    cover=((lt>b0)&(lt<b1)).all(-1).mean()
    if cover>.5:return None
    return tr,y,R
def cut_chain(T):
    """the bodies of a strung-together piece, or None"""
    X=s.tri(T);c=X.mean(1);R=rect(c[::max(1,len(c)//6000)][:,[0,2]]);q=np.floor(c/.04).astype(int);lo=q.min(0)-3;q-=lo;sh=q.max(0)+4
    V=np.zeros(sh,bool);V[tuple(q.T)]=1;V=ndimage.binary_closing(V,np.ones((1,4,1)));up=V.sum(1);plan=up>0
    long=max(R[3]-R[2],R[5]-R[4])
    if long<1.2 or (long<2.4 and plan.sum()*.0016/R[0]>.55):return None
    for r in(1,2,3):                                  # necks up to about 10, 18 and 26 cm wide, narrow ones first
        M=ndimage.binary_closing(up>=3);M=ndimage.binary_erosion(M,iterations=r);lab,n=ndimage.label(M,np.ones((3,3)))
        ok=[]
        for k in range(1,n+1):
            m=ndimage.binary_dilation(lab==k,iterations=r);col=V.transpose(0,2,1)[m]
            if m.sum()*.0016>=.05 and col[:,:int(.25/.04)+3].any() and col.any(0).sum()*.04>=.2:ok.append(k)
        if len(ok)>1:break
    else:return None
    seed=np.where(np.isin(lab,ok),lab,0);own=np.zeros_like(lab);fr=seed
    d,ix=ndimage.distance_transform_edt(seed==0,return_indices=True)
    # geodesic over the piece's own floor plan first, plain nearest for the rest
    own=seed.copy();pl=ndimage.binary_dilation(plan)
    while True:
        g_=ndimage.grey_dilation(own,size=(3,3));nw=(own==0)&pl&(g_>0)
        if not nw.any():break
        own[nw]=g_[nw]
    own=np.where(own>0,own,seed[ix[0],ix[1]]);w=own[q[:,0],q[:,2]]
    return [T[w==k] for k in np.unique(w) if (w==k).sum()>=60]
g={};log=[]
if '6' in RULES:
    todo=list(PC);PC=[]
    while todo:
        p=todo.pop(0);r=cut_chain(np.array(p['tris'])) if len(p['tris'])>=300 else None
        if not r or len(r)<2:PC.append(p);continue
        r.sort(key=lambda t:-len(t));root=p.get('from',p['id']);n0=sum(x['id'].startswith(root+'-c') for x in PC+todo);new=[]
        for k,t_ in enumerate(r):
            q=rebox(p,t_)
            if k:q['id']=f'{root}-c{n0+k}';q['from']=root;q['underTris']=[];q['looseTris']=[]
            new.append(q)
        log.append(f"{p['id']} was strung together: "+', '.join(f"{q['id'][5:]} {q['dimensions']['width']:.2f}x{q['dimensions']['depth']:.2f}x{q['dimensions']['height']:.2f}" for q in new));todo+=new
if '1' in RULES or '2' in RULES:
    changed=True
    while changed:
        changed=False
        for i in range(len(PC)):
            for j in range(i+1,len(PC)):
                p,q=PC[i],PC[j]
                if p.get('done') or q.get('done'):continue
                sh_=share(p,q)
                if sh_<.3 or not touching(p,q):continue
                T=np.array(p['tris']+q['tris']);big,small=(p,q) if len(p['tris'])>=len(q['tris']) else (q,p)
                r=cut_table(T) if '2' in RULES else None
                if r is not None:
                    tr=r[0];A=rebox(big,T[tr],r[2][1]);B=rebox(small,T[~tr]);A['done']=B['done']=1
                    nT=lambda z,m:len(set(map(tuple,z['tris']))&set(map(tuple,T[m].tolist())))
                    if nT(big,tr)+nT(small,~tr)<nT(small,tr)+nT(big,~tr):A['id'],B['id']=small['id'],big['id']
                    A['kind']='table';B['kind']='front';PC[i],PC[j]=A,B;log.append(f"table {A['id']} top {r[1]:.2f} m, {B['id']} apart");changed=True
                elif '1' in RULES and sh_>=SAME_SPOT:
                    PC[i]=rebox(big,T);PC.pop(j);g[small['id']]=None;log.append(f"{small['id']} joined to {big['id']} ({sh_:.2f} same spot)");changed=True
                if changed:break
            if changed:break
    if '2' in RULES:
        for i,p in enumerate(list(PC)):
            if p.get('done') or len(p['tris'])<300:continue
            T=np.array(p['tris']);r=cut_table(T)
            if r is None:continue
            tr=r[0];A=rebox(p,T[tr],r[2][1]);B=rebox(p,T[~tr]);B['id']=p['id']+'-b';B['from']=p.get('from',p['id']);B['underTris']=[];B['looseTris']=[];A['kind']='table';B['kind']='front'
            PC[PC.index(p)]=A;PC.append(B);log.append(f"table {A['id']} top {r[1]:.2f} m, {B['id']} cut off it")
hide=[]
for p in PC:
    T=np.array(p['tris']);X=s.tri(T);top=X[...,1].max(1);A,up=areas(X);fl=np.zeros(len(T),bool)
    if '3' in RULES and p['dimensions']['height']>.2:fl=((top<.06)&(up>.75))|(top<.035);T=T[~fl];X=X[~fl]
    p['tris']=T.tolist();o,d=p['scanOrigin'],p['dimensions'];a=o.get('rotation',0) or 0
    if '4' in RULES:
        l=loc(X.mean(1)[:,[0,2]]-[o['x'],o['z']],a);q=np.floor(np.c_[l[:,0]+d['width']/2,X.mean(1)[:,1],l[:,1]+d['depth']/2]/.04).astype(int)
        n=np.maximum(1,np.ceil(np.array([d['width'],d['height'],d['depth']])/.04)).astype(int);ok=((q>=0)&(q<n)).all(1);M=np.zeros(n,bool);M[tuple(q[ok].T)]=1
        # how much of its box the scan closes off when looked through from the front, the side and the top
        M=ndimage.binary_closing(np.pad(M,2))[2:-2,2:-2,2:-2];p['closed']=float(min(M.any(0).mean(),M.any(1).mean(),M.any(2).mean()))
        if p.get('kind') or p['closed']<.75:p['shape']='open'
    if '5' in RULES and p.get('underTris'):
        U=np.array(p['underTris']);Y=s.tri(U);c=Y.mean(1);l=loc(c[:,[0,2]]-[o['x'],o['z']],a);ins=(abs(l[:,0])<d['width']/2+.05)&(abs(l[:,1])<d['depth']/2+.05)&(c[:,1]<d['height']+.05)&(Y[...,1].max(1)>.06)
        poly=[np.array([v['x'],v['z']]) for v in json.load(open(f'{W}/scan/room-preview.json'))['metadata']['floorPolygon']];cen=np.mean(poly,0);off=np.full(len(c),9.)
        for k in range(len(poly)):
            u,v=poly[k],poly[(k+1)%len(poly)];t=(v-u)/np.linalg.norm(v-u);nn=np.array([-t[1],t[0]]);nn*=np.sign((cen-u)@nn);off=np.minimum(off,abs((c[:,[0,2]]-u)@nn))
        h_=ins&(off>.06);p['scraps']=int(h_.sum());hide+=U[h_].tolist()
    g[p['id']]={'scanOrigin':p['scanOrigin'],'dimensions':p['dimensions'],'tris':p['tris'],**({'from':p['from']} if 'from' in p else {})}
    log.append(f"{p['id']:18s} {p.get('kind',''):6s} {p.get('shape','-'):5s} closed {p.get('closed',0):.2f} floor {int(fl.sum()):4d} scraps {p.get('scraps',0):4d} tris {len(T):5d} {d['width']:.2f}x{d['depth']:.2f}x{d['height']:.2f}")
    p.pop('done',None)
info['pieces']=PC;json.dump(info,open(op,'w'));json.dump({'pieces':g,'hide':hide},open(og,'w'));print('\n'.join(log))
