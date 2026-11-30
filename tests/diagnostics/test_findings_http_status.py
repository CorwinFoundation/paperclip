import importlib.util
from pathlib import Path
import unittest
import urllib.error

spec = importlib.util.spec_from_file_location('probe', Path(__file__).parents[2] / 'scripts/diagnostics/findings-http-status.py')
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

class Fake:
    def __init__(self, status): self.status = status; self.calls = []
    def open(self, req, timeout):
        self.calls.append((req, timeout))
        raise urllib.error.HTTPError(req.full_url, self.status, 'SECRET', {}, None)

class Tests(unittest.TestCase):
    def test_fixed_get_and_sanitized_errors(self):
        for status in (200, 301, 401, 403, 404, 502):
            f = Fake(status)
            result = m.probe({'QA_BAC_URL': 'https://gateway.example', 'QA_BAC_TOKEN': 'SECRET'}, f)
            self.assertEqual(result['http_status'], status)
            self.assertNotIn('SECRET', str(result))
            req, timeout = f.calls[0]
            self.assertEqual(req.method, 'GET')
            self.assertEqual(req.full_url, 'https://gateway.example' + m.ROUTE)
            self.assertIsNone(req.data)
            self.assertEqual(timeout, 15)
        self.assertIn('ambiguous', m.classify(403))
    def test_invalid_configuration_never_sends(self):
        for url in ('http://gateway.example', 'https://u:p@gateway.example', 'https://gateway.example?secret=x'):
            f = Fake(200)
            self.assertEqual(m.probe({'QA_BAC_URL': url, 'QA_BAC_TOKEN': 'SECRET'}, f)['classification'], 'configuration_refused')
            self.assertFalse(f.calls)
    def test_base_path_matches_worker_construction(self):
        f = Fake(403)
        result = m.probe({'QA_BAC_URL': 'https://gateway.example/private/SECRET/', 'QA_BAC_TOKEN': 'SECRET'}, f)
        self.assertEqual(f.calls[0][0].full_url, 'https://gateway.example/private/SECRET' + m.ROUTE)
        self.assertEqual(result['http_status'], 403)
        self.assertNotIn('SECRET', str(result))
    def test_bounded_refusal_reasons(self):
        cases = [
            ({'QA_BAC_URL': 'https://gateway.example'}, 'credential_missing'),
            ({'QA_BAC_URL': 'https://[SECRET', 'QA_BAC_TOKEN': 'SECRET'}, 'url_parse_failed'),
            ({'QA_BAC_URL': 'http://gateway.example', 'QA_BAC_TOKEN': 'SECRET\n'}, 'credential_header_invalid'),
        ]
        for env, reason in cases:
            with self.subTest(reason=reason):
                f = Fake(200)
                result = m.probe(env, f)
                self.assertIn(reason, result['refusal_reasons'])
                self.assertNotIn('SECRET', str(result))
                self.assertNotIn('gateway.example', str(result))
                self.assertEqual(result['configuration_flags']['credential_present'], bool(env.get('QA_BAC_TOKEN')))
                self.assertFalse(f.calls)
    def test_redirect_is_not_followed(self):
        self.assertIsNone(m.NoRedirect().redirect_request(None, None, 302, '', {}, 'https://other.example'))
    def test_transport_exception_is_sanitized(self):
        class Broken:
            def open(self, *a, **kw): raise OSError('SECRET')
        result = m.probe({'QA_BAC_URL': 'https://gateway.example', 'QA_BAC_TOKEN': 'SECRET'}, Broken())
        self.assertEqual(result, {'classification': 'transport_failed', 'http_status': None})

if __name__ == '__main__': unittest.main()
