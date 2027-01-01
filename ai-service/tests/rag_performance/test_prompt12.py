import sys
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import benchmark_threads as bench
from app.rag import embedder as e, pipeline as p
from app.rag.pdf_parser import PageContent

ID = '11111111-1111-4111-8111-111111111111'
LOG = 'ai_service.rag.performance'


def concurrent(fn):
    gate = Barrier(4, timeout=5)

    def request(_):
        gate.wait()
        return fn()

    with ThreadPoolExecutor(4) as pool:
        return list(pool.map(request, range(4)))


class Prompt12(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(e, '_default_embedder', None))
        self.st = Mock()
        self.enterContext(patch.dict(sys.modules, sentence_transformers=self.st))
        self.model = self.st.SentenceTransformer.return_value
        vec = Mock()
        vec.tolist.return_value = [1.] + [0.] * 383
        self.model.encode.return_value = [vec]

    def test_threads(self):
        torch = Mock()
        for n in (0, True, 3, 16, '4'):
            with self.assertRaises(ValueError):
                bench.configure(torch, n)
        torch.set_num_threads.assert_not_called()
        for n in bench.THREADS:
            torch.get_num_threads.return_value = n
            bench.configure(torch, n)
            torch.set_num_threads.assert_called_with(n)

    def test_concurrent_lazy(self):
        cls = e.LocalEmbedder

        def slow(factory):
            time.sleep(.05)
            return factory()

        with patch.object(e, 'LocalEmbedder', side_effect=lambda: slow(cls)) as ctor:
            wrappers = concurrent(e.get_embedder)
            ctor.assert_called_once()
        self.assertTrue(all(x is wrappers[0] for x in wrappers))
        self.st.SentenceTransformer.assert_not_called()
        self.st.SentenceTransformer.side_effect = lambda _, **kwargs: slow(object)
        models = concurrent(lambda: e.get_embedder().model)
        self.assertTrue(all(x is models[0] for x in models))
        self.st.SentenceTransformer.assert_called_once()

    def test_retry_model_failure(self):
        err = RuntimeError('sensitive')
        self.st.SentenceTransformer.side_effect = [err, self.model]
        with self.assertLogs(LOG) as logs, self.assertRaises(RuntimeError) as caught:
            e.get_embedder().embed_query('private')
        self.assertIs(caught.exception, err)
        self.assertIn('model_initialization status=failed', logs.output[0])
        self.assertEqual(len(logs.output), 1)
        self.assertIs(e.get_embedder().model, self.model)

    def test_shared_ingest_retrieve(self):
        domain = p.DomainContext(thesis_id=ID, field='private', topic='private')
        pages = [PageContent(7, 'private chunk')]
        with patch.object(p, 'parse_pdf', return_value=pages), \
                patch.object(p, 'extract_domain_context', return_value=domain) as provider, \
                patch.object(p, 'upsert_document_chunks') as db, \
                patch.object(p, 'search_similar_chunks', return_value=[]) as search, \
                self.assertLogs(LOG) as logs:
            result = p.ingest_document(ID, 'private.pdf', database_url='private_url')
            self.assertEqual(p.retrieve_chunks(ID, 'private query').chunks, [])
        self.assertEqual(result, p.IngestResponse(thesis_id=ID, total_pages=1,
                                                  total_chunks=1, domain_context=domain))
        provider.assert_called_once()
        db.assert_called_once()
        search.assert_called_once()
        chunk, = db.call_args.kwargs['chunks']
        self.assertEqual((chunk.thesis_id, chunk.page_number, chunk.chunk_index, chunk.content),
                         (ID, 7, 0, 'private chunk'))
        self.st.SentenceTransformer.assert_called_once()
        self.assertEqual(self.model.encode.call_count, 2)
        first = self.model.encode.call_args_list[0].kwargs
        self.assertEqual(first['batch_size'], 32)
        self.assertIs(first['normalize_embeddings'], True)
        self.assertEqual([r.args[0] for r in logs.records], [
            'pdf_parsing', 'chunking', 'model_initialization', 'embedding_inference',
            'embedding_validation', 'domain_context', 'database_upsert',
            'ingest_total', 'embedding_inference'])
        for line in logs.output:
            self.assertIn('status=ok elapsed_s=', line)
            self.assertNotIn('private', line)
            self.assertNotIn(ID, line)
            self.assertNotIn('[1.0', line)

    def test_failure_skips_later_stages(self):
        err = ValueError('private')
        with patch.object(p, 'parse_pdf', side_effect=err), self.assertLogs(LOG) as logs, \
                self.assertRaises(ValueError) as caught:
            p.ingest_document(ID, 'private')
        self.assertIs(caught.exception, err)
        self.assertEqual([r.args[:2] for r in logs.records],
                         [('pdf_parsing', 'failed'), ('ingest_total', 'failed')])
        self.assertNotIn('private', str(logs.output))
