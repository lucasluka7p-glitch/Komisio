"""Private, offline photo OCR. Stdout is consumed only by the authenticated bridge."""
import sys,json,logging,re,time,gc,ctypes
if sys.platform != 'win32':
 import resource
logging.disable(logging.CRITICAL)
if sys.argv[1:]==['--check']:
 import onnxruntime,cv2
 from rapidocr_onnxruntime import RapidOCR
 print(json.dumps({'ready':True,'engine':'rapidocr-local'}));raise SystemExit(0)
from PIL import Image,ImageOps
import numpy as np,cv2
cv2.setNumThreads(1)
from rapidocr_onnxruntime import RapidOCR
from rapidocr_onnxruntime.utils.infer_engine import OrtInferSession
from rapidocr_onnxruntime.ch_ppocr_det.text_detect import TextDetector
from rapidocr_onnxruntime.ch_ppocr_det.utils import DetPreProcess
from rapidocr_onnxruntime.ch_ppocr_rec.text_recognize import TextRecognizer
from onnxruntime import SessionOptions,GraphOptimizationLevel
def session_options(config):
 result=SessionOptions();result.log_severity_level=4
 result.enable_cpu_mem_arena=False;result.enable_mem_pattern=False
 result.intra_op_num_threads=1;result.inter_op_num_threads=1
 result.graph_optimization_level=GraphOptimizationLevel.ORT_ENABLE_BASIC
 return result
OrtInferSession._init_sess_opts=staticmethod(session_options)
# A false thin text box must not allocate an unbounded recognition tensor.
resize_text=TextRecognizer.resize_norm_img
TextRecognizer.resize_norm_img=lambda self,img,ratio:resize_text(self,img,min(ratio,48))
# RapidOCR 1.4.4 otherwise silently increases max-side detection to 2,000 px.
# Detection uses a bounded thumbnail; recognition still crops the original image.
detection_side=1120
TextDetector.get_preprocess=lambda self,max_wh:DetPreProcess(detection_side,'max',self.mean,self.std)
Image.MAX_IMAGE_PIXELS=20_000_000
engine=RapidOCR(intra_op_num_threads=1,inter_op_num_threads=1,rec_batch_num=1,cls_batch_num=1,det_limit_type='max',det_limit_side_len=960,print_verbose=False)
def read(pixels,turn_lines=False):
 # The per-line direction classifier turns short upright numbers (999 read as 666).
 # It only serves to understand a page that is not upright.
 result,_=engine(pixels,use_cls=turn_lines)
 return [{'box':[[round(float(x),2),round(float(y),2)] for x,y in box],'text':str(text)[:1000],'confidence':round(float(score)*100)} for box,text,score in (result or [])[:1000] if float(score)>=0.45 and str(text).strip()]
def document_view(image):
 # Remove only uniform dark screenshot margins, then locate a large closed
 # document boundary. Never choose a small text/table box inside the page.
 pixels=np.array(image.convert('RGB'));gray=cv2.cvtColor(pixels,cv2.COLOR_RGB2GRAY)
 rows=np.mean(gray>65,axis=1)>.45;cols=np.mean(gray>65,axis=0)>.45
 ys=np.flatnonzero(rows);xs=np.flatnonzero(cols);cropped=False
 if len(ys) and len(xs):
  x0=max(0,int(xs[0])-8);x1=min(gray.shape[1],int(xs[-1])+9);y0=max(0,int(ys[0])-8);y1=min(gray.shape[0],int(ys[-1])+9)
  if (y1-y0)*(x1-x0)>gray.size*.28 and (y1-y0)*(x1-x0)<gray.size*.92:
   pixels=pixels[y0:y1,x0:x1];cropped=True
 h,w=pixels.shape[:2];scale=min(1,1000/max(h,w));small=cv2.resize(pixels,None,fx=scale,fy=scale)
 edges=cv2.Canny(cv2.cvtColor(small,cv2.COLOR_RGB2GRAY),40,120)
 contours,_=cv2.findContours(edges,cv2.RETR_LIST,cv2.CHAIN_APPROX_SIMPLE)
 candidates=[]
 for contour in contours:
  area=cv2.contourArea(contour);fraction=area/(small.shape[0]*small.shape[1]);poly=cv2.approxPolyDP(contour,.025*cv2.arcLength(contour,True),True)
  if not .18<fraction<.96 or len(poly)!=4 or not cv2.isContourConvex(poly):continue
  x,y,cw,ch=cv2.boundingRect(poly)
  if not .4<cw/ch<2.1 or area/(cw*ch)<.65:continue
  candidates.append((area,poly.reshape(4,2).astype('float32')/scale))
 if candidates:
  points=max(candidates,key=lambda item:item[0])[1];s=points.sum(axis=1);d=np.diff(points,axis=1).ravel()
  tl=points[np.argmin(s)];br=points[np.argmax(s)];tr=points[np.argmin(d)];bl=points[np.argmax(d)]
  width=int(max(np.linalg.norm(tr-tl),np.linalg.norm(br-bl)));height=int(max(np.linalg.norm(bl-tl),np.linalg.norm(br-tr)))
  if width>150 and height>100:
   matrix=cv2.getPerspectiveTransform(np.array([tl,tr,br,bl]),np.array([[0,0],[width-1,0],[width-1,height-1],[0,height-1]],dtype='float32'))
   pixels=cv2.warpPerspective(pixels,matrix,(width,height));cropped=True
 return cv2.cvtColor(pixels,cv2.COLOR_RGB2BGR),cropped
def strength(lines):
 return sum(len(l['text'])*l['confidence'] for l in lines)
def doubtful(lines):
 # Upside-down text gives few, uncertain characters; a quarter turn gives tall boxes.
 long=[np.array(l['box']).max(axis=0)-np.array(l['box']).min(axis=0) for l in lines if len(l['text'])>=4]
 if len(long)<4:return True
 if sum(h>w*1.5 for w,h in long)>len(long)*.4:return True
 return strength(lines)/max(1,sum(len(l['text']) for l in lines))<86
def upright(lines,height):
 # Quarter turns and upside-down pages. Printed titles and optical zones decide;
 # without one of these anchors, the photo keeps its orientation.
 sizes=[]
 for line in lines:
  box=np.array(line['box']);w,h=box.max(axis=0)-box.min(axis=0)
  if len(line['text'])>=6:sizes.append((w,h,line))
 if len(sizes)<3:return 0
 compact=lambda t:re.sub(r'[^A-Z0-9<]','',t.upper())
 title=lambda t:bool(re.search(r'CERTIFICATD?.?I?MMATRIC|CARTENATIONALE|PASSEPORT|IDENTITYCARD|REPUBLIQUEFRAN',compact(t)))
 zone=lambda t:len(compact(t))>=26 and '<<' in compact(t)
 vertical=sum(h>w*1.5 for w,h,_ in sizes)>len(sizes)*.6
 axis=0 if vertical else 1
 points=np.array([np.array(l['box']).mean(axis=0)[axis] for _,_,l in sizes]);low,high=points.min(),max(points.max(),points.min()+1)
 score=0
 for value,(_,_,line) in zip(points,sizes):
  side=(value-low)/(high-low)
  if title(line['text']):score+=1 if side>.5 else -1
  if zone(line['text']):score+=1 if side<.5 else -1
 # A title on the right (or a zone on the left) means the top of the page is on the right.
 if vertical:return 90 if score>0 else 270 if score<0 else 0
 return 180 if score>0 else 0
def recognize(path):
 global detection_side
 with Image.open(path) as source:
  if source.width>7000 or source.height>7000 or source.width*source.height>20_000_000:raise ValueError('Image dimensions')
  source.draft('RGB',(2000,2000));image=ImageOps.exif_transpose(source);image.thumbnail((2000,2000))
  pixels,cropped=document_view(image)
 detection_side=640;started=time.monotonic();lines=read(pixels)
 # Each line is turned separately by the engine, which may read 999 as 666.
 # Read a turned page again upright while the time budget allows it.
 if doubtful(lines) and time.monotonic()-started<5:
  oriented=read(pixels,True);degrees=upright(oriented,pixels.shape[0])
  if degrees and time.monotonic()-started<8:
   turned=np.ascontiguousarray(np.rot90(pixels,{90:1,180:2,270:3}[degrees]));again=read(turned)
   if len(again)>=len(oriented)*.7:pixels=turned;lines=again;cropped=True
   else:lines=oriented
  elif strength(oriented)>strength(lines):lines=oriented
 # A small identity on a whole photographed sheet needs its own detector scale.
 # The document title anchors the region; unrelated marks on the sheet do not.
 header=next((l for l in lines if re.search(r'CARTE.*IDENTIT|IDENTITY.?CARD',l['text'],re.I)),None)
 if header and not any(re.search(r'^(NOM|PRENOMS?)\s*[/ :]',l['text'],re.I) for l in lines) and time.monotonic()-started<6:
  box=np.array(header['box']);left,top=box.min(axis=0);right,bottom=box.max(axis=0);width=right-left;h,w=pixels.shape[:2]
  x0=max(0,int(left-width*.7));y0=max(0,int(top-width*.18));x1=min(w,int(right+width*.35));y1=min(h,int(top+width*1.0))
  if (x1-x0)*(y1-y0)<w*h*.8 and x1-x0>150 and y1-y0>100:
   focused=read(pixels[y0:y1,x0:x1])
   if len(focused)>=len(lines)*.7:lines=focused;cropped=True
 # Run detection at a second bounded scale while reading character crops
 # from the same original pixels. Free native scratch buffers between passes.
 # The two views complement small labels without retaining large detector tensors.
 alternates=[]
 if time.monotonic()-started<5:
  gc.collect()
  try:ctypes.CDLL(None).malloc_trim(0)
  except Exception:pass
  detection_side=768
  alternative=read(pixels)
  if alternative:alternates.append(alternative)
 peak_mib = None if sys.platform == 'win32' else round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/1024)
 return {'lines':lines,'alternates':alternates,'documentCropped':cropped,'engine':'rapidocr-local','durationMs':round((time.monotonic()-started)*1000),'peakMiB':peak_mib}
if sys.argv[1:]==['--stream']:
 for line in sys.stdin:
  try:result=recognize(json.loads(line)['path'])
  except Exception:result={'error':'read_failed'}
  print(json.dumps(result),flush=True)
  gc.collect()
  try:ctypes.CDLL(None).malloc_trim(0)
  except Exception:pass
else:print(json.dumps(recognize(sys.argv[1])),flush=True)
