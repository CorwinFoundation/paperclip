#!/usr/bin/python3 -I
"""One-shot status-only reader for fixed retained workflows; run with worker Python.

No installation or sudoers change. Execute through the authorized host lane.
Response streams are closed without consuming a body.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
from urllib.parse import urlsplit

SERVICE = 'backbond-scan-intake.service'
WORKFLOWS = (
    '0b845d09083c12076c3877efbf7a50ba',
    '9e46f6bb62ca61fbc6e8e424238f7b88',
    'a97fb9b04d0923bdc1ff587dbf82d07c',
    '999f037d04c5e23194874863b152bff5',
    '9217ba9f8ca00682bf78ab4152df9572',
    '3fe04cbd878cdf9f67a86915d263d286',
)
TRANSPORT_KEYS = ('HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
                  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
                  'SSL_CERT_FILE', 'SSL_CERT_DIR')


def service_pid():
    value = int(subprocess.check_output(['/usr/bin/systemctl', 'show', SERVICE,
                '--property=MainPID', '--value'], timeout=5, stderr=subprocess.DEVNULL).strip())
    if value <= 1:
        raise ValueError()
    return value


def probe(env, client):
    base = env.get('QA_BAC_URL', '').rstrip('/')
    token = env.get('QA_BAC_TOKEN', '')
    try:
        parsed = urlsplit(base)
        valid = (parsed.scheme == 'https' and parsed.hostname and not parsed.username
                 and not parsed.password and not parsed.query and not parsed.fragment
                 and token and '\r' not in token and '\n' not in token)
    except ValueError:
        valid = False
    if not valid:
        return {'classification': 'configuration_refused', 'results': []}
    results = []
    for ident in WORKFLOWS:
        try:
            # httpx.get uses Client defaults; stream keeps those transport defaults
            # while preventing download of report artifacts in the response body.
            with client.stream('GET', base + '/findings/v1/workflows/' + ident,
                               headers={'Authorization': 'Bearer ' + token},
                               timeout=30, follow_redirects=False) as response:
                status = response.status_code
            classification = ('http_ok' if status == 200 else
                              'authentication_rejected' if status == 401 else
                              'denied_or_unknown_workflow_ambiguous' if status == 403 else
                              'route_or_workflow_not_found_ambiguous' if status == 404 else
                              'redirect_refused' if 300 <= status < 400 else
                              'server_or_upstream_failure' if status >= 500 else 'http_response_received')
            results.append({'workflow_id': ident, 'http_status': status, 'classification': classification})
        except Exception:
            results.append({'workflow_id': ident, 'http_status': None, 'classification': 'transport_failed'})
    return {'classification': 'fixed_retained_statuses', 'results': results}


def main():
    if os.geteuid() != 0 or len(sys.argv) != 1:
        return {'classification': 'requires_root_and_zero_arguments'}
    try:
        before = service_pid()
        env = {}
        for entry in Path(f'/proc/{before}/environ').read_bytes().split(b'\0'):
            key, _, value = entry.partition(b'=')
            if key.decode() in (*TRANSPORT_KEYS, 'QA_BAC_URL', 'QA_BAC_TOKEN'):
                env[key.decode()] = value.decode()
        for key in TRANSPORT_KEYS:
            os.environ.pop(key, None)
            if key in env:
                os.environ[key] = env[key]
        import httpx
        with httpx.Client() as client:
            result = probe(env, client)
        if service_pid() != before:
            return {'classification': 'service_changed_discarded'}
        return {**result, 'service_pid': before, 'method': 'GET',
                'transport': 'worker_python_httpx_defaults',
                'parity_limit': 'outside_service_sandbox_and_process', 'response_body_read': False}
    except Exception:
        return {'classification': 'runtime_inspection_failed'}


if __name__ == '__main__':
    print(json.dumps(main(), sort_keys=True))
