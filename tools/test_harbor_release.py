"""Run the download picker in headless Firefox against synthetic GitHub responses."""
import http.server
import json
from pathlib import Path
import queue
import subprocess
import tempfile
import threading
import unittest

ROOT = Path(__file__).resolve().parents[1] / 'downloads'
BASE = 'https://github.com/chasefkss-creator/game-harbor/releases/download/'


def release(n):
    tag = f'windows-host-v0.1.0-preview.{n}'
    files = ['Game-Harbor-Lighthouse-Setup-x64.exe',
             f'Game-Harbor-Lighthouse-Preview-{n}-linux-x64.zip', 'SHA256SUMS']
    return dict(tag_name=tag, published_at=f'2090-01-{n:02}T00:00:00Z', draft=False, prerelease=True,
                assets=[dict(name=f, state='uploaded', size=100, browser_download_url=BASE+tag+'/'+f) for f in files])


class TestDownloads(unittest.TestCase):
    def test_release_selection(self):
        results = queue.Queue()
        partial = release(21)
        partial['assets'].pop()
        wrong = release(22)
        wrong['assets'][0]['browser_download_url'] = 'https://example.org/other.exe'
        cases = [[release(19), dict(release(20), draft=True), partial, wrong, release(18)],
                 [dict(release(20), prerelease=False), release(19)], [], None]
        selector = (ROOT/'harbor-builds.js').read_text()
        script = (ROOT/'harbor-release.js').read_text().strip().rstrip(';')
        page = (ROOT/'index.html').read_text()
        section = page[page.index('<section class="panel wide" id="game-harbor"'):].split('</section>')[0]+'</section>'

        class Fixture(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                tests = '''
                const results=[];
                for(const data of CASES){
                  document.querySelector('main').innerHTML=SECTION;
                  const fetch=async()=>{if(!data)throw Error('offline');return {ok:true,json:async()=>data}};
                  await SCRIPT;
                  const get=k=>document.querySelector('[data-harbor="'+k+'"]');
                  results.push([get('badge').textContent,...['windows','linux','notes','sums','previous'].map(k=>get(k).href)])
                }
                const x=new XMLHttpRequest();x.open('POST','/',false);x.send(JSON.stringify(results));
                '''.replace('CASES',json.dumps(cases)).replace('SECTION',json.dumps(section)).replace('SCRIPT',script)
                self.send_response(200)
                self.send_header('Content-Type','text/html;charset=utf-8')
                self.end_headers()
                self.wfile.write(('<main></main><script>'+selector+'\n(async()=>{'+tests+'})()</script>').encode())

            def do_POST(self):
                results.put(json.loads(self.rfile.read(int(self.headers['Content-Length']))))
                self.send_response(204)
                self.end_headers()

        with http.server.ThreadingHTTPServer(('127.0.0.1',0),Fixture) as srv, tempfile.TemporaryDirectory() as tmp:
            threading.Thread(target=srv.serve_forever,daemon=True).start()
            try:
                subprocess.run(['firefox','--headless','--no-remote','--profile',tmp,'--screenshot',tmp+'/test.png',
                                f'http://127.0.0.1:{srv.server_port}/'],check=True,timeout=30)
                first,stable,empty,offline=results.get(timeout=3)
            finally:
                srv.shutdown()
        self.assertIn('19 · In testing',first[0])
        for link in first[1:5]:
            self.assertIn('preview.19',link)
        self.assertIn('preview.18',first[5])
        self.assertEqual(stable[0],'Lighthouse Preview 20')
        self.assertIn('preview.19',stable[5])
        self.assertEqual(empty,offline)
        self.assertRegex(offline[0], r'^Lighthouse Preview [0-9]+ · In testing$')
        preview = offline[0].split()[2]
        for link in offline[1:5]:
            self.assertIn(f'preview.{preview}/' if '/download/' in link else f'preview.{preview}', link)


if __name__ == '__main__':
    unittest.main()
