import json,struct,io,numpy as np
from PIL import Image
CT={5126:np.float32,5125:np.uint32,5123:np.uint16,5121:np.uint8};NC={'SCALAR':1,'VEC2':2,'VEC3':3,'VEC4':4}
def load(p):
    b=open(p,'rb').read();jl=struct.unpack('<I',b[12:16])[0];return json.loads(b[20:20+jl]),b[28+jl:]
def acc(g,B,i):
    a=g['accessors'][i];v=g['bufferViews'][a['bufferView']];o=v.get('byteOffset',0)+a.get('byteOffset',0);n=NC[a['type']];return np.frombuffer(B,CT[a['componentType']],a['count']*n,o).reshape(-1,n)
def img_raw(g,B,i):
    v=g['bufferViews'][g['images'][i]['bufferView']];o=v.get('byteOffset',0);return B[o:o+v['byteLength']]
def save(p,g,B,newimgs):
    """rewrite with replaced image bytes"""
    out=bytearray();vs=[]
    im={g['images'][i]['bufferView']:(i,d) for i,d in newimgs.items()}
    for k,v in enumerate(g['bufferViews']):
        o=v.get('byteOffset',0);d=im[k][1] if k in im else B[o:o+v['byteLength']]
        out.extend(b'\0'*(-len(out)%4));vs.append({**v,'byteOffset':len(out),'byteLength':len(d)});out.extend(d)
    out.extend(b'\0'*(-len(out)%4));g={**g,'bufferViews':vs,'buffers':[{'byteLength':len(out)}]}
    js=json.dumps(g).encode();js+=b' '*(-len(js)%4)
    open(p,'wb').write(struct.pack('<III',0x46546C67,2,28+len(js)+len(out))+struct.pack('<II',len(js),0x4E4F534A)+js+struct.pack('<II',len(out),0x4E4942)+bytes(out))
