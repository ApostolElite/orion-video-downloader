"""Opt-in browser checks, run only in a clean, temporary Firefox profile."""
import subprocess
import time
from selenium.common.exceptions import WebDriverException

def fixtures(out):
    # Only the demo pages use these libraries. No dependencies are distributed in the ZIP.
    subprocess.run(["npm","install","--prefix",str(out),"--no-save","--no-package-lock",
                    "--ignore-scripts","--no-fund","--no-audit","video.js@8.23.4","plyr@3.7.8",
                    "hls.js@1.5.18","dashjs@4.7.4"],check=True,timeout=140)
    for fmt,args,file in [
        ("hls",["-hls_time","1","-hls_segment_type","fmp4","-hls_playlist_type","vod"],"demo.m3u8"),
        ("dash",["-seg_duration","1"],"demo.mpd")]:
        subprocess.run(["ffmpeg","-v","error","-y","-i","ep1.mp4","-vf","scale=320:180",
                        "-c:v","libx264","-pix_fmt","yuv420p","-g","10","-threads","2","-an",
                        "-f",fmt,*args,file],cwd=out,check=True)
    for name,lib,init in [
        ("VideoJS","video.js/dist/video.min.js","window.player=videojs(v);player.src({src:'player.webm',type:'video/webm'});"),
        ("Plyr","plyr/dist/plyr.min.js","v.src='player.webm';window.player=new Plyr(v,{loadSprite:false,storage:{enabled:false}});"),
        ("HlsJS","hls.js/dist/hls.min.js","window.hls=new Hls();hls.loadSource('demo.m3u8');hls.attachMedia(v);"),
        ("DashJS","dashjs/dist/dash.all.min.js","window.dashPlayer=dashjs.MediaPlayer().create();dashPlayer.initialize(v,'demo.mpd',false);")]:
        assert (out/'node_modules'/lib).is_file()
        (out/(name+'.html')).write_text('<!doctype html><meta charset="utf-8"><title>'+name+
          '</title><video id="media" class="video-js" playsinline muted controls loop></video>'+
          '<script src="node_modules/'+lib+'"></script><script>const v=document.querySelector("video");'+init+'</script>')

def check(driver, url, label, name, local):
    start=time.monotonic()
    driver.set_page_load_timeout(12)
    status={}
    try:
        try:
            driver.get(url)
        except WebDriverException:
            pass
        for _ in range(24):
            status=driver.execute_script("""
              const v=document.querySelector('video');
              const host=!!document.querySelector("html > div[style*='2147483647']");
              if(!v)return {host,title:document.title};
              if(v.paused){v.muted=true;v.play().catch(()=>{});}
              return {host,time:v.currentTime,ready:v.readyState,error:v.error?.code,
                      playing:!v.paused,frames:v.getVideoPlaybackQuality?.().totalVideoFrames};
            """)
            if status.get('playing') and status['ready']>=2 and status['time']>0.15:
                state=driver.execute_script("""
                  const v=document.querySelector('video');v.pause();
                  if(arguments[0]&&v.seekable.length)v.currentTime=0.5;
                  return v.paused;
                """,local)
                time.sleep(.15)
                driver.execute_script("document.querySelector('video').play().catch(()=>{})")
                time.sleep(.35)
                ok=driver.execute_script("""
                  const v=document.querySelector('video');
                  return !v.paused && !v.error && v.readyState>=2 &&
                    ((v.getVideoPlaybackQuality?.().totalVideoFrames||0)>arguments[0] ||
                    v.currentTime>arguments[1]+.1);
                """,status.get("frames") or 0,status["time"])
                if state and ok and (label=="baseline" or status.get('host')):
                    print("PLAYER",name,label,"PASS",status,flush=True)
                    return True
            if time.monotonic()-start>18:break
            time.sleep(.35)
    except WebDriverException as e:
        status['exception']=type(e).__name__
    finally:
        driver.set_page_load_timeout(120)
        driver.get('about:blank')
    print("PLAYER",name,label,"UNCONFIRMED",status,flush=True)
    return False

def run(driver,port,label):
    results={}
    for name in ['VideoJS','Plyr','HlsJS','DashJS']:
        results[name]=check(driver,f'http://127.0.0.1:{port}/{name}.html',label,name,True)
    for name,url in [
        ('MDN','https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4'),
        ('WebKit','https://webkit.org/blog/6784/new-video-policies-for-ios/'),
        ('MDN-WebM','https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.webm'),
        ('Wikimedia','https://commons.wikimedia.org/wiki/File:Rotating_earth_(large).ogv')]:
        results[name]=check(driver,url,label,name,False)
    return results
