#!/usr/bin/python3 -I
"""Fixed read-only intake identity probe. Install root-owned; accepts no arguments."""
import json
import os
from pathlib import Path
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

SERVICE = 'backbond-scan-intake.service'
ROUTE = '/findings/v1/workflows/beaaa47224_nonexistent_diagnostic'


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def classify(status):
    if status == 401:
        return 'authentication_rejected'
    if status == 403:
        return 'denied_or_unknown_workflow_ambiguous'
    if status == 404:
        return 'route_or_workflow_not_found_ambiguous'
    if 300 <= status < 400:
        return 'redirect_refused'
    if status >= 500:
        return 'server_or_upstream_failure'
    return 'http_response_received'


def probe(env, opener):
    base = env.get('QA_BAC_URL', '').rstrip('/')
    token = env.get('QA_BAC_TOKEN', '')
    flags = {'url_present': bool(base), 'credential_present': bool(token)}
    reasons = []
    try:
        url = urllib.parse.urlsplit(base)
        flags.update(https_scheme=url.scheme == 'https', hostname_present=bool(url.hostname),
                     base_path_present=url.path not in ('', '/'))
        for refused, reason in (
                (url.scheme != 'https', 'https_required'),
                (not url.hostname, 'hostname_missing'),
                (bool(url.username or url.password), 'userinfo_present'),
                (bool(url.query), 'query_present'),
                (bool(url.fragment), 'fragment_present')):
            if refused:
                reasons.append(reason)
    except ValueError:
        reasons.append('url_parse_failed')
    if not token:
        reasons.append('credential_missing')
    if '\r' in token or '\n' in token:
        reasons.append('credential_header_invalid')
    if reasons:
        return {'classification': 'configuration_refused', 'http_status': None,
                'configuration_flags': flags, 'refusal_reasons': reasons}
    request = urllib.request.Request(base + ROUTE,
        headers={'Authorization': 'Bearer ' + token}, method='GET')
    try:
        with opener.open(request, timeout=15) as response:
            status = response.status
    except urllib.error.HTTPError as error:
        status = error.code
        error.close()
    except Exception:
        return {'classification': 'transport_failed', 'http_status': None}
    return {'classification': classify(status), 'http_status': status}


def pid():
    value = subprocess.check_output(['/usr/bin/systemctl', 'show', SERVICE,
        '--property=MainPID', '--value'], stderr=subprocess.DEVNULL, timeout=5)
    value = int(value.strip())
    if value <= 1:
        raise ValueError()
    return value


def main():
    if len(sys.argv) != 1 or os.geteuid() != 0:
        return {'classification': 'requires_root_and_zero_arguments', 'http_status': None}
    try:
        before = pid()
        # Decode only the two needed values. Never export or serialize the environment.
        raw = Path(f'/proc/{before}/environ').read_bytes()
        env = {}
        for entry in raw.split(b'\0'):
            key, _, value = entry.partition(b'=')
            if key in (b'QA_BAC_URL', b'QA_BAC_TOKEN'):
                env[key.decode()] = value.decode()
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
        result = probe(env, opener)
        if pid() != before:
            return {'classification': 'service_changed_discarded', 'http_status': None}
        return {**result, 'service_pid': before, 'method': 'GET',
                'target': 'fixed_nonexistent_workflow', 'identity': 'deployed_intake'}
    except Exception:
        return {'classification': 'runtime_inspection_failed', 'http_status': None}


if __name__ == '__main__':
    print(json.dumps(main(), sort_keys=True))
