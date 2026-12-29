"""NOAA on this machine, for the browser harness: python tests/weather_stub.py PORT
  /cgi-bin/filter_gfs_0p25.pl    the forecast: made-up weather for any request (tests/_grib.py), in real GRIB2
  /cache/metars.cache.csv.gz     the recorded reports of tests/fixtures/weather, moved to the present hour
  /cache/tafs.cache.xml.gz       and the recorded forecasts
  /say?fail=500                  from now on every answer is that status; /say?fail=0 ends it
  /hits                          how often each was asked: {"field": n, "metars": n, "tafs": n}
tests/ui/server.sh points CNS_NOMADS_BASE and CNS_AWC_BASE at it."""
import gzip
import http.server
import json
import os
import re
import sys
import time
from urllib.parse import parse_qs, urlsplit

sys.path[:0] = [os.path.dirname(os.path.abspath(__file__)), os.path.dirname(os.path.dirname(os.path.abspath(__file__)))]
import _grib  # noqa: E402
import weather  # noqa: E402

FIXTURES = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'weather')
RECORDED = weather.stamp('2026-12-29T14:12Z')
hits, fail = {'field': 0, 'metars': 0, 'tafs': 0}, 0


def moved(name):
    """A recorded file with every time moved by the whole hours since it was recorded."""
    shift = (int(time.time()) - RECORDED) // 3600 * 3600
    with open(os.path.join(FIXTURES, name), encoding='utf-8') as f:
        return gzip.compress(re.sub(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.000Z', lambda m: weather.iso(weather.stamp(m[0]) + shift)[:-1] + ':00.000Z', f.read()).encode())


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        global fail
        u, status, body = urlsplit(self.path), 200, b''
        if u.path == '/say':
            fail = int(parse_qs(u.query)['fail'][0])
        elif u.path == '/hits':
            body = json.dumps(hits).encode()
        else:
            kind = 'field' if u.path.startswith('/cgi-bin/filter_gfs') else 'metars' if 'metars' in u.path else 'tafs' if 'tafs' in u.path else None
            status = 404 if kind is None else fail or 200
            if kind:
                hits[kind] += 1
            if status == 200:
                body = _grib.answer(self.path) if kind == 'field' else moved({'metars': 'awc-metars.csv', 'tafs': 'awc-tafs.xml'}[kind])
        self.send_response(status)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except OSError:
            pass

    def log_message(self, *a):
        pass


if __name__ == '__main__':
    http.server.ThreadingHTTPServer(('127.0.0.1', int(sys.argv[1])), Handler).serve_forever()
