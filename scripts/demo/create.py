from PIL import Image, ImageDraw
import math, random, subprocess
from pathlib import Path
out=Path('demo-output')
out.mkdir(exist_ok=True)
for i,(w,h) in enumerate([(1920,1080),(1920,1080),(1280,720),(1920,1080)],1):
    img=Image.new('RGB',(960,540))
    d=ImageDraw.Draw(img)
    pal=[((24,57,100),(240,167,119)),((22,83,104),(133,203,196)),((34,42,99),(227,134,160)),((28,59,86),(147,188,220))][i-1]
    for y in range(540):
        t=y/540
        d.line((0,y,960,y),fill=tuple(int(a+(b-a)*t) for a,b in zip(*pal)))
    d.ellipse((650-i*82,78,720-i*82,148),fill=(255,222,170))
    for j,col in enumerate([(84,114,142),(55,91,116),(32,64,92),(21,42,66)]):
        p=[(0,540)]
        for x in range(0,961,12):
            y=int(235+j*65 + 44*math.sin(x/110+j+i)+23*math.sin(x/45+j*2))
            p.append((x,y))
        p += [(960,540)]
        d.polygon(p,fill=col)
    img.save(out/f'poster{i}.png')
    subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-y','-loop','1','-i',str(out/f'poster{i}.png'),'-vf',f'scale={w}:{h}','-t','4','-r','10','-c:v','libx264','-preset','ultrafast','-threads','2','-pix_fmt','yuv420p','-movflags','+faststart',str(out/f'ep{i}.mp4')],check=True)
