"""Furniture by name: Grounding DINO tiny (int8, local CPU) on every photo. Fixed list of household words, the same for every room."""
import numpy as np,onnxruntime as ort,time,sys,pickle
from PIL import Image;from tokenizers import Tokenizer;from pathlib import Path
import os
R=Path(os.environ.get('DINO_DIR') or Path(__file__).resolve().parent/'dino');tk=None;ses=None
# words are asked in a few short lists: the model mixes words up in one long list
LISTS=[['bed','mattress','sofa','chair','office chair','stool','bench','table','desk'],['cabinet','dresser','wardrobe','bookshelf','shelf','rack','drawers','nightstand'],
 ['box','storage bin','laundry basket','suitcase','bag','trash can','pile of clothes','electric fan','fitness equipment'],['refrigerator','television','mirror','curtain','window','door','washing machine','appliance']]
def sess():
    global ses
    global tk
    if ses is None:o=ort.SessionOptions();o.intra_op_num_threads=int(os.environ.get('DINO_THREADS') or 8);ses=ort.InferenceSession(str(R/'model_int8.onnx'),o,providers=['CPUExecutionProvider']);tk=Tokenizer.from_file(str(R/'tokenizer.json'))
    return ses
def photo(im):
    im=im.convert('RGB');s=800/max(im.size);w,h=round(im.width*s),round(im.height*s);a=np.zeros((800,800,3),np.float32);a[:h,:w]=(np.asarray(im.resize((w,h),Image.BILINEAR),np.float32)/255-[.485,.456,.406])/[.229,.224,.225];m=np.zeros((800,800),np.int64);m[:h,:w]=1;return a.transpose(2,0,1)[None],m[None],w/800,h/800
def ask(im,words,thr=.2):
    x,pm,fw,fh=photo(im);sess();e=tk.encode(' . '.join(words)+' .');ids=np.array([e.ids],np.int64)
    lo,bx=sess().run(['logits','pred_boxes'],dict(pixel_values=x,input_ids=ids,token_type_ids=np.zeros_like(ids),attention_mask=np.ones_like(ids),pixel_mask=pm));p=1/(1+np.exp(-lo[0,:,:ids.shape[1]].astype(np.float64)))
    # tokens of each word
    dots=[i for i,t in enumerate(e.tokens) if t=='.'];st=1;sp=[]
    for d in dots:sp.append((st,d));st=d+1
    S=np.stack([p[:,a:b].mean(1) for a,b in sp],1);k=S.max(1)>thr;c,s=S.argmax(1)[k],S.max(1)[k];b=bx[0][k].astype(float);B=np.c_[b[:,0]-b[:,2]/2,b[:,1]-b[:,3]/2,b[:,0]+b[:,2]/2,b[:,1]+b[:,3]/2]
    # which frame are the boxes in: the padded square, or the photo? decided by the caller's test
    return [(words[i],float(q),bb) for i,q,bb in zip(c,s,B)],(fw,fh)
