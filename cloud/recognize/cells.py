"""Objects from photo outlines, for any room. Every photo is outlined on its own (SAM 2); outlines are matched between photos by the 3D surface they
cover, and joined when the photos that see both agree that one outline holds both (view consensus, after Yan et al., MaskClustering, CVPR 2024).
Then plain rules for furniture: what does not stand on the floor belongs to what carries it."""
from common import *
from scipy import ndimage
from scipy.spatial import cKDTree
CELL=.04
def wall_gap(m):
    """metres from the nearest wall of the outline, inside positive"""
    P=m.poly;d=np.full(len(m.c),9.);cen=P.mean(0)
    for k in range(len(P)):
        a,b=P[k],P[(k+1)%len(P)];e=(b-a)/np.linalg.norm(b-a);n=np.array([-e[1],e[0]]);n*=np.sign((cen-a)@n);d=np.minimum(d,(m.c[:,[0,2]]-a)@n)
    return d
P=dict(min_cells=15,vis=.3,contain=.8,agree=.9,under=.3,max_share=.45,furn=.5,floor=.07,small=.12,height=.12)
class Cells:
    """4 cm cells of everything that is not plainly floor, wall or ceiling"""
    def __init__(s,m):
        s.m=m;d=s.gap=wall_gap(m);ceil=m.info['ceilingHeight'];P_=m.poly;al=np.zeros(len(m.c))
        for k in range(len(P_)):e=P_[(k+1)%len(P_)]-P_[k];e=e/np.linalg.norm(e);al=np.maximum(al,np.where(np.abs((m.c[:,[0,2]]-P_[k])@[-e[1],e[0]])<.2,np.abs(m.N[:,0]*-e[1]+m.N[:,2]*e[0]),0))
        h=m.c[:,1];s.cand=~((h<.035)|((h<.07)&(np.abs(m.N[:,1])>.8))|(h>ceil-.15)|(d<.06)|((d<.12)&(al>.9)))
        q=np.floor(m.c/CELL).astype(int);q-=q.min(0);s.dim=q.max(0)+1;key=np.ravel_multi_index(q.T,s.dim);u,inv=np.unique(key[s.cand],return_inverse=True)
        s.of=np.full(len(m.c),-1);s.of[s.cand]=inv;s.n=len(u);a=m.A[s.cand];s.area=np.bincount(inv,a);s.pos=np.stack([np.bincount(inv,m.c[s.cand][:,i]*a)/s.area for i in range(3)],1);s.low=np.full(s.n,9.);np.minimum.at(s.low,inv,m.X[s.cand][...,1].min(1))
        s.nb=cKDTree(s.pos).query_pairs(CELL*1.9,output_type='ndarray')
def spread(C,own,reach=8):
    """cells no outline claims go to the object they hang together with"""
    own=own.copy();a,b=C.nb.T
    for _ in range(reach):
        x=np.r_[a,b];y=np.r_[b,a];t=(own[x]>=0)&(own[y]<0)
        if not t.any():break
        K=own.max()+1;w=np.unique(y[t]*K+own[x[t]],return_counts=True);c=w[0]//K;g=w[0]%K;o=np.lexsort((-w[1],c));c,g=c[o],g[o];f=np.r_[True,c[1:]!=c[:-1]];own[c[f]]=g[f]
    return own
def furniture(C,own,p=P,log=print):
    """what does not stand on the floor by itself goes with what carries it or what it touches most; scraps likewise"""
    import heapq
    own=own.copy();a,b=C.nb.T;cells={g:np.where(own==g)[0] for g in np.unique(own[own>=0])};W={g:{} for g in cells}
    ga,gb=own[a],own[b];z=(ga!=gb)&(ga>=0)&(gb>=0)
    for x,y,i,k in zip(ga[z].tolist(),gb[z].tolist(),a[z],b[z]):                       # (carried from below counts more)
        W[x][y]=W[x].get(y,0)+1+2*(C.pos[k,1]<C.pos[i,1]-.01);W[y][x]=W[y].get(x,0)+1+2*(C.pos[i,1]<C.pos[k,1]-.01)
    def st(g):c=cells[g];return C.area[c].sum(),np.percentile(C.low[c],2)<p['floor'] and C.area[c].sum()>=p['small'] and np.percentile(C.pos[c,1],98)>=p['height']
    S={g:st(g) for g in cells};hp=[(S[g][0],g) for g in cells if not S[g][1]];heapq.heapify(hp)
    while hp:
        ar,g=heapq.heappop(hp)
        if g not in cells or S[g][0]!=ar or S[g][1] or not W[g]:continue
        t=max(W[g],key=W[g].get);cells[t]=np.r_[cells[t],cells.pop(g)]
        for y,w in W.pop(g).items():
            W[y].pop(g,None)
            if y!=t:W[t][y]=W[t].get(y,0)+w;W[y][t]=W[y].get(t,0)+w
        S[t]=st(t)
        if not S[t][1]:heapq.heappush(hp,(S[t][0],t))
    own[:]=-1
    for g,c in cells.items():own[c]=g
    return own
def to_tris(m,C,own):l=np.full(len(m.c),-1);z=C.of>=0;l[z]=own[C.of[z]];return l
