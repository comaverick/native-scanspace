import json,struct,numpy as np
from PIL import Image
class Scan:
    def __init__(s,W):
        s.info=json.load(open(__import__('os').environ.get('PIECES_JSON') or f'{W}/pieces.json'));b=open(f'{W}/scan/mesh.bin','rb').read();_,ver,nv,ni=struct.unpack('<4I',b[:16]);f=11 if ver==2 else 8
        s.V=np.frombuffer(b,np.float32,nv*f,16).reshape(nv,f);s.off=np.array([c['vertexOffset'] for c in s.info['chunks']])
    def tri(s,T):T=np.array(T).reshape(-1,4);return s.V[T[:,1:]+s.off[T[:,0]][:,None]][...,:3]
