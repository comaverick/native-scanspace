"""Objects from outlines on wide views, for any room. A thing is real when the same 3D shape comes back in the outlines of many views.
Every outline is a first guess; outlines of other views that agree with it vote on its cells; its worth is how well, on average, ANY outline fits it
in ALL views that see it. The best ones that do not overlap become pieces; what is left goes with what it hangs on (fuse.py)."""
from cells import *
FP=P
G=dict(match=.6,vis=.3,keep=.35,alpha=.25,over=.3,stand=.08,small=.12,height=.1,reach=6)
def lift(m,C,W,TV):
    X,F,seen=[],[],[];K=sorted(W);src=[]
    for fi,k in enumerate(K):
        T=TV[k][::2,::2];c=np.where(T>=0,C.of[T],-1);ok=c>=0;tot=np.bincount(c[ok],minlength=C.n);seen.append(tot>=2);anyp=T>=0
        for s,mk in W[k]:
            b=mk&ok
            if b.sum()<60 or b.sum()<.5*(mk&anyp).sum():continue
            x=(np.bincount(c[b],minlength=C.n)>.5*tot)&(tot>=2)
            if x.sum()>=10:X.append(x);F.append(fi);src.append(s)
    return np.array(X),np.array(F),np.array(seen),src
def propose(C,X,F,seen,p=G,log=print):
    ar=C.area.astype(np.float32);Xf=X.astype(np.float32);Xa=Xf*ar;a=Xa.sum(1);I=Xa@Xf.T;vis=Xa@seen.T.astype(np.float32)           # vis[i,f]: area of outline i that view f sees
    nf=len(seen);n=len(X);IoU=np.zeros((n,n),np.float32)
    for f in range(nf):j=np.where(F==f)[0];v=vis[:,f][:,None];inter=I[:,j];o=seen[f];mj=a[j][None]                                   # outline j of view f against i as f sees it; parts of j that i's view misses do not count
    # parts of j hidden in i's own view: use only cells both views see
    S=seen.astype(np.float32);IoU=np.zeros((n,n),np.float32)
    for f in range(nf):
        j=np.where(F==f)[0]
        for g in range(nf):
            i=np.where(F==g)[0]
            if not len(i) or not len(j):continue
            both=S[f]*S[g];vi=Xa[i]@both;vj=Xa[j]@both;it=I[np.ix_(i,j)];u=vi[:,None]+vj[None]-it;big=(vi[:,None]>p['vis']*a[i][:,None]);IoU[np.ix_(i,j)]=np.where(big,it/np.maximum(u,1e-9),0)
    P=[];seenP=[]
    for i in range(n):
        s=IoU[i]>=p['match'];s[i]=True
        # one outline per view: the best
        b={}
        for j in np.where(s)[0]:
            if F[j] not in b or IoU[i,j]>IoU[i,b[F[j]]]:b[F[j]]=j
        j=np.array(list(b.values()));v=Xf[j].sum(0);o=S[F[j]].sum(0);q=(v>=.5*o)&(o>0)
        if q.sum()>=15:P.append(q);seenP.append(len(j))
    P=np.array(P);sup=np.array(seenP)
    # same proposal many times: keep one
    Pf=P.astype(np.float32);pa=(Pf*ar).sum(1);o=np.argsort(-sup);keep=[]
    II=(Pf*ar)@Pf.T;U=pa[:,None]+pa[None]-II;J=II/U;dead=np.zeros(len(P),bool)
    for i in o:
        if not dead[i]:keep.append(i);dead|=J[i]>.85
    P,sup,pa=P[keep],sup[keep],pa[keep];Pf=Pf[keep]
    # worth: the best fit in every view that sees a good part of it
    fit=np.zeros(len(P));cnt=np.zeros(len(P));Pa=Pf*ar
    for f in range(nf):
        j=np.where(F==f)[0];v=Pa@S[f];z=v>p['vis']*pa;cnt+=z
        if len(j):it=Pa@Xf[j].T;u=v[:,None]+a[j][None]-it;fit+=np.where(z,(it/np.maximum(u,1e-9)).max(1),0)
    worth=fit/np.maximum(cnt,1);log(f'{n} outlines in {nf} views, {len(P)} different shapes');return P,worth,pa,sup,cnt
