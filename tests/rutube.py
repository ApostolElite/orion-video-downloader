"""Optional RUTUBE test using a public A/V sync test and an ephemeral profile."""
import json
import subprocess
import time
from pathlib import Path
from selenium.webdriver.common.by import By
from selenium.common.exceptions import WebDriverException

def run(driver,installed,folder):
    label="installed" if installed else "baseline"
    driver.set_page_load_timeout(25)
    try:
        try:
            driver.get('https://rutube.ru/video/e86933f7e666987f1834c1078a48e022/')
        except WebDriverException:
            pass
        for _ in range(16):
            state=driver.execute_script("""
              const v=document.querySelector('video');
              if(v?.paused){v.muted=true;v.play().catch(()=>{});}
              const paths=performance.getEntriesByType('resource').map(e=>new URL(e.name).pathname);
              return {title:document.title.includes('Тест наушников'),duration:v?.duration||0,
                time:v?.currentTime,error:v?.error?.code,ready:v?.readyState,
                hls:paths.filter(x=>x.includes('.m3u8')).length,
                dash:paths.filter(x=>x.includes('.mpd')).length,
                options:paths.filter(x=>x.includes('/video/options/')).length};
            """)
            if (state.get('time') or 0)>1 and 101<=state['duration']<=107:break
            time.sleep(1)
        print('RUTUBE',label,state,flush=True)
        if not installed:return
        host=driver.find_element(By.CSS_SELECTOR,"html > div[style*='2147483647']")
        host.click()
        time.sleep(7)
        panel=host.shadow_root
        cards=panel.find_elements(By.CSS_SELECTOR,'article')
        print('RUTUBE cards',len(cards),flush=True)
        for card in cards[:6]:
            tags=card.find_element(By.CSS_SELECTOR,'.ovd-tags').text
            print('RUTUBE format',tags[:100],flush=True)
            if not any(t in tags for t in ['1:43','1:44','1:45']):continue
            if not state['title'] or not 101<=state['duration']<=107:continue
            def current():
                return next(c for c in panel.find_elements(By.CSS_SELECTOR,'article') if c.find_element(By.CSS_SELECTOR,'.ovd-tags').text==tags)
            current().find_element(By.CSS_SELECTOR,'.ovd-thumb').click()
            vid=current().find_element(By.CSS_SELECTOR,'.ovd-preview video')
            for _ in range(40):
                if driver.execute_script('const v=arguments[0];return v.readyState>=2||v.hidden||!!v.error',vid):break
                time.sleep(.5)
            print('RUTUBE clip',driver.execute_script("const v=arguments[0];return [v.hidden,v.src.startsWith('blob:'),v.networkState,v.readyState,v.error?.code]",vid),current().find_element(By.CSS_SELECTOR,'.ovd-preview-buffer').text[:90],flush=True)
            driver.execute_script('const v=arguments[0];v.muted=true;v.play().catch(()=>{});',vid)
            time.sleep(1)
            print('RUTUBE preview',driver.execute_script('const v=arguments[0];return [v.readyState,v.error?.code,v.currentTime,v.videoWidth,v.videoHeight,v.getVideoPlaybackQuality()?.totalVideoFrames]',vid),flush=True)
            print('RUTUBE preview status',current().find_element(By.CSS_SELECTOR,'.ovd-preview-buffer').text[:80],flush=True)
            current().find_element(By.CSS_SELECTOR,'.ovd-preview button').click()
            current().find_element(By.CSS_SELECTOR,'button.primary').click()
            for _ in range(60):
                time.sleep(1)
                buttons=current().find_elements(By.CSS_SELECTOR,'button.primary')
                if not buttons:continue
                if buttons[0].text.strip()!='Сохранить':break
                buttons[0].click()
                for _ in range(12):
                    time.sleep(1)
                    for path in Path(folder).iterdir():
                        if path.suffix not in ['.mp4','.ts','.webm']:continue
                        info=subprocess.run(['ffprobe','-v','quiet','-show_entries','stream=codec_type,codec_name,duration','-of','json',str(path)],capture_output=True,timeout=10)
                        if info.returncode==0:
                            print('RUTUBE saved',path.stat().st_size,json.loads(info.stdout)['streams'],flush=True)
                            return
                break
            print('RUTUBE save unconfirmed',flush=True)
            break
    except (WebDriverException,StopIteration,subprocess.TimeoutExpired) as e:
        print('RUTUBE',label,type(e).__name__,flush=True)
    finally:
        driver.set_page_load_timeout(120)
        driver.get('about:blank')
