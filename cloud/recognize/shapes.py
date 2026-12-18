"""Best set of shapes that do not overlap: most scan covered by shapes that many views agree on."""
from objs import *;from scipy.optimize import milp,LinearConstraint,Bounds;from scipy.sparse import lil_matrix
H=dict(G,gamma=2.,beta=0.,keep=.4,over=.15)
"""Candidates = shapes many views agree on + the pieces the shape step already had, judged by the same views. Built-in things are left to the room."""
K=dict(H,stand=.25,gamma=3.,beta=0.,keep=.35,delta=0.,flat=.2,tall=1.2,ceil=.35)
def pool(m,C,X,F,seen,Q_,p=K):
    P,worth,pa,sup,cnt=Q_;ar=C.area.astype(np.float32);l0=m.labels();z=C.of>=0;M=np.zeros((C.n,l0.max()+2));np.add.at(M,(C.of[z],l0[z]+1),m.A[z]);g=M.argmax(1)-1;E=np.array([g==k for k in range(l0.max()+1)])
    S=seen.astype(np.float32);Xf=X.astype(np.float32);ax=(Xf*ar).sum(1);Ea=E*ar;ea=Ea.sum(1);fit=np.zeros(len(E));c=np.zeros(len(E));s2=np.zeros(len(E))
    for f in range(len(S)):
        j=np.where(F==f)[0];v=Ea@S[f];w=v>p['vis']*ea;c+=w
        if len(j):it=Ea@Xf[j].T;b=(it/np.maximum(v[:,None]+ax[j][None]-it,1e-9)).max(1);fit+=w*b;s2+=w*(b>.6)
    P=np.r_[P,E];worth=np.r_[worth,fit/np.maximum(c,1)];pa=np.r_[pa,ea];cnt=np.r_[cnt,c];sup=np.r_[sup,s2];ours=np.r_[np.zeros(len(Q_[0]),bool),np.ones(len(E),bool)];B=[]
    ceil=m.info['ceilingHeight']
    for q in P:
        x=C.pos[q][:,[0,2]];w=C.area[q];y=x-np.average(x,axis=0,weights=w);u=np.linalg.svd((y*w[:,None]).T@y)[0];t=y@u[:,1];hi=np.percentile(C.pos[q,1],97);lo=np.percentile(C.low[q],3);B.append((np.percentile(t,95)-np.percentile(t,5),hi,lo,ceil-hi,(g[q]<0).mean()))
    return dict(P=P,worth=worth,pa=pa,sup=sup,cnt=cnt,ours=ours,thin=np.array([b[0] for b in B]),hi=np.array([b[1] for b in B]),low=np.array([b[2] for b in B]),ceil=np.array([b[3] for b in B]),new=np.array([b[4] for b in B]))
def solve(C,L,p=K):
    room=(L['ceil']<p['ceil'])|((L['thin']<p['flat'])&(L['hi']-L['low']>p['tall']))
    z=np.where((L['worth']>p['keep'])&(L['cnt']>=3)&(L['low']<p['stand'])&(L['pa']>=p['small'])&(L['hi']>=p['height'])&~room)[0];Q=L['P'][z];a=L['pa'][z];W=L['worth'][z];I=(Q.astype(np.float32)*C.area.astype(np.float32))@Q.T.astype(np.float32)
    i,j=np.where(np.triu(I>p['over']*np.minimum(a[:,None],a[None]),1));v=a*W**p['gamma']*np.minimum(1,L['sup'][z]/np.maximum(L['cnt'][z],1)+.05)**p['delta']+p['beta'];A=lil_matrix((max(len(i),1),len(z)))
    for r,(x,y) in enumerate(zip(i,j)):A[r,x]=A[r,y]=1
    s=milp(-v,integrality=np.ones(len(z)),bounds=Bounds(0,1),constraints=LinearConstraint(A.tocsr(),-np.inf,1),options=dict(time_limit=10));k=z[np.round(s.x).astype(bool)];own=np.full(C.n,-1)
    for n_,q in enumerate(k[np.argsort(L['worth'][k])]):own[L['P'][q]]=n_
    return own,k
def finish(m,C,own,p=K):return to_tris(m,C,furniture(C,spread(C,own,3),dict(FP,floor=p['stand'])))
"""Second version: one connected body per shape, new things only when nearly every view agrees, loose scraps stay with the room."""
from scipy.sparse import csr_matrix;from scipy.sparse.csgraph import connected_components as cc
K2=dict(K,gamma=6.,delta=1.,beta=0.,keep=.4,over=.15,sure=.8,new=.5,gap=.12,scrap=.06,reach=3,whole=.35,inner=None,hang=1,wall=2.05)
def body(C,q,near):
    """the main mass: parts within `gap` of each other"""
    i=np.where(q)[0];a,b=near;z=q[a]&q[b];ix=np.full(C.n,-1);ix[i]=np.arange(len(i));k,l=cc(csr_matrix((np.ones(z.sum()),(ix[a[z]],ix[b[z]])),(len(i),len(i))),directed=False);w=np.bincount(l,C.area[i]);o=np.zeros(C.n,bool);o[i[l==w.argmax()]]=1;return o
def prep(m,C,L,p=K2):
    near=cKDTree(C.pos).query_pairs(p['gap'],output_type='ndarray').T;P=np.array([body(C,q,near) for q in L['P']]);L=dict(L,P=P,pa=(P*C.area).sum(1));ceil=m.info['ceilingHeight'];T,H_,Lo,N_=[],[],[],[];l0=m.labels();z=C.of>=0;M=np.zeros((C.n,l0.max()+2));np.add.at(M,(C.of[z],l0[z]+1),m.A[z]);g=M.argmax(1)-1
    for q in P:
        x=C.pos[q][:,[0,2]];w=C.area[q];y=x-np.average(x,axis=0,weights=w);t=y@np.linalg.svd((y*w[:,None]).T@y)[0][:,1];T.append(np.percentile(t,95)-np.percentile(t,5));H_.append(np.percentile(C.pos[q,1],97));Lo.append(np.percentile(C.low[q],3));N_.append(w[g[q]<0].sum()/w.sum())
    L.update(thin=np.array(T),hi=np.array(H_),low=np.array(Lo),new=np.array(N_),near=near,g=g);L['ceil']=ceil-L['hi'];return L
def pieces(m,C,L,p=K2,ret=False):
    z=C.of>=0;L['up']=np.bincount(C.of[z],m.A[z]*(np.abs(m.N[z,1])<.4),C.n)/C.area
    ok=(L['new']<p['new'])|(L['worth']>p['sure']);wo=np.where(ok,L['worth'],0);own,k=solve(C,dict(L,worth=wo),p)
    if p['inner'] is not None:
        # a thing that stands by itself inside a bigger shape, and that the views agree on at least as well, is cut off it
        for i in k:
            G_=L['P'][i]&(own>=0);cand=np.where((wo>=wo[i]+p['inner'])&(L['pa']<.6*L['pa'][i])&(L['pa']>=max(p['small'],.12*L['pa'][i]))&(L['low']<.12)&(L['cnt']>=3)&(L['hi']>=p['height']))[0]
            cand=[c for c in cand if C.area[L['P'][c]&G_].sum()>.9*L['pa'][c]]
            if cand:
                c=max(cand,key=lambda c:wo[c]*L['pa'][c]**.25);R=G_&~L['P'][c]
                if np.percentile(C.low[R],3)<.12 and C.area[body(C,R,L['near'])].sum()>.8*C.area[R].sum():own[L['P'][c]&G_]=own.max()+1
    # what the shape step had as furniture, and what hangs right on a piece, goes along; everything else stays with the room
    free=own<0;s=spread(C,own,p['reach']);own=np.where(free&(L['g']<0),-1,s)                                   # room bits do not join
    near=L['near'];a,b=near;i=(own[a]>=0)&(own[a]==own[b]);_,l=cc(csr_matrix((np.ones(i.sum()),(a[i],b[i])),(C.n,C.n)),directed=False)
    big={}
    for o in np.unique(own[own>=0]):
        c=own==o;w=np.bincount(l[c],C.area[c]);big[o]=w.argmax()
    stray=np.array([own[x]>=0 and l[x]!=big[own[x]] for x in range(C.n)]);own[stray]=-1
    # a piece of the shape step that is still mostly free stays as it was
    for o in np.unique(L['g'][L['g']>=0]):
        c=L['g']==o;r=c&(own<0)
        if C.area[r].sum()>p['whole']*C.area[c].sum() and C.area[r].sum()>=p['small']:
            if p['hang'] and np.percentile(C.low[r],3)>p['stand']:
                # it hangs over something: it is the top of what it is nearest to, within a hand
                w=np.where((own>=0)&~r)[0];d,i=cKDTree(C.pos[w]).query(C.pos[r],distance_upper_bound=.2);h=np.isfinite(d)
                if h.any():own[r]=np.bincount(own[w[i[h]]]).argmax();continue
            own[r]=own.max()+1
    # a table and what is pushed under it, told apart by the table rule, stay two things
    kd=[x.get('kind') for x in m.info['pieces']]
    for o in np.unique(own[own>=0]):
        c=own==o;w=[(C.area[c&(L['g']==k)].sum()/max(C.area[L['g']==k].sum(),1e-9)) for k in range(len(kd))];tb=[k for k in range(len(kd)) if kd[k]=='table' and w[k]>.5];fr=[k for k in range(len(kd)) if kd[k]=='front' and w[k]>.5]
        if tb and fr:
            s1=c&np.isin(L['g'],tb);s2=c&np.isin(L['g'],fr);r=c&~s1&~s2;fr_=s2.copy()
            if r.any():fr_[np.where(r)[0]]=cKDTree(C.pos[s2]).query(C.pos[r])[0]<cKDTree(C.pos[s1]).query(C.pos[r])[0]
            own[fr_]=own.max()+1
    # furniture of the shape step no shape covers: a body of its own if it stands and is big enough, else the neighbour it touches most
    left=np.where((own<0)&(L['g']>=0),L['g'],-1);nx=own.max()+1
    for o in np.unique(left[left>=0]):
        c=left==o;j=np.where(c)[0];i=c[a]&c[b];ix=np.full(C.n,-1);ix[j]=np.arange(len(j));n_,ll=cc(csr_matrix((np.ones(i.sum()),(ix[a[i]],ix[b[i]])),(len(j),len(j))),directed=False)
        for q in range(n_):
            w=j[ll==q];ar=C.area[w].sum()
            if ar<.02:continue
            if ar>=p['small'] and np.percentile(C.low[w],3)<.12 and np.percentile(C.pos[w,1],97)>=p['height']:
                # touching one thing nearly all round its rim? then it is that thing's
                own[w]=nx;nx+=1;continue
            t=np.isin(a,w)!=np.isin(b,w);y=np.where(np.isin(a[t],w),own[b[t]],own[a[t]]);y=y[y>=0]
            if len(y):own[w]=np.bincount(y).argmax()
    if p['wall']:
        # wall, door or curtain: upright and higher than a door's top, or a thin upright sheet
        for o in np.unique(own[own>=0]):
            q=own==o;w=C.area[q];hi=np.percentile(C.pos[q,1],97);x=C.pos[q][:,[0,2]];y=x-np.average(x,axis=0,weights=w);s=y@np.linalg.svd((y*w[:,None]).T@y)[0][:,1];th=np.percentile(s,95)-np.percentile(s,5);up=(L['up'][q]*w).sum()/w.sum()
            if (hi>p['wall'] and up>.8) or (th<p['flat'] and hi-np.percentile(C.low[q],3)>p['tall'] and up>.8):own[q]=-1
    return (own,k) if ret else own
