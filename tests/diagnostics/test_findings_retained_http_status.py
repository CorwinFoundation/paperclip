import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('reader', Path(__file__).parents[2] / 'scripts/diagnostics/findings-retained-http-status.py')
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

class Client:
    def __init__(self, status=200): self.status = status; self.calls = []; self.closed = 0
    def stream(self, method, url, **kwargs):
        self.calls.append((method, url, kwargs))
        return self
    def __enter__(self): return self
    @property
    def status_code(self): return self.status
    def __exit__(self, *args): self.closed += 1
    @property
    def content(self): raise AssertionError('body must not be read')

class Tests(unittest.TestCase):
    def test_fixed_get_no_body_redirects_or_unbounded_targets(self):
        client = Client(403)
        result = m.probe({'QA_BAC_URL': 'https://example.test/base/', 'QA_BAC_TOKEN': 'SECRET'}, client)
        self.assertEqual(len(client.calls), 6)
        self.assertEqual(client.closed, 6)
        for ident, call in zip(m.WORKFLOWS, client.calls):
            method, url, kw = call
            self.assertEqual(method, 'GET')
            self.assertEqual(url, 'https://example.test/base/findings/v1/workflows/' + ident)
            self.assertEqual(kw, {'headers': {'Authorization': 'Bearer SECRET'}, 'timeout': 30, 'follow_redirects': False})
        self.assertNotIn('SECRET', str(result))
        self.assertTrue(all(r['classification'] == 'denied_or_unknown_workflow_ambiguous' for r in result['results']))
    def test_invalid_config_never_sends(self):
        for base in ['http://example.test', 'https://u:p@example.test', 'https://example.test?q=x', 'https://[bad']:
            client = Client()
            self.assertEqual(m.probe({'QA_BAC_URL': base, 'QA_BAC_TOKEN': 'SECRET'}, client)['classification'], 'configuration_refused')
            self.assertEqual(client.calls, [])
    def test_transport_errors_do_not_leak(self):
        class Broken:
            def stream(self, *args, **kwargs): raise OSError('SECRET')
        result = m.probe({'QA_BAC_URL': 'https://example.test', 'QA_BAC_TOKEN': 'SECRET'}, Broken())
        self.assertNotIn('SECRET', str(result))
        self.assertTrue(all(r['classification'] == 'transport_failed' for r in result['results']))

if __name__ == '__main__': unittest.main()
