"""Run directly with python tests/test_narration_rubric.py."""
from contextlib import redirect_stdout
from importlib.util import module_from_spec, spec_from_file_location
from io import BytesIO, StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = spec_from_file_location("judge", Path(__file__).resolve().parents[1] / "scripts" / "score-narration.py")
judge = module_from_spec(spec)
spec.loader.exec_module(judge)


class RubricTests(unittest.TestCase):
    def evaluate(self, scores, source_index):
        row = dict(scores=scores, source_index=source_index, script_index=0, explanation="句子内容正确")
        body = json.dumps({"message":{"content":json.dumps(row)}}).encode()
        with patch.object(judge.request, "build_opener") as client:
            client.return_value.open.return_value = BytesIO(body)
            verdict = judge.review("http://localhost", "test", "老师拿了两台。结果有差异。", "", "老师拿了两台。", "第三人称", "均衡", "他拿出计算器。")
            packet = json.loads(client.return_value.open.call_args[0][0].data)
            self.assertEqual(set(json.loads(packet["messages"][1]["content"])), {"source","previous","preceding_source","script","perspective","detail"})
            return verdict

    def test_evidence_and_each_dimension_gate(self):
        high = dict.fromkeys(judge.CRITERIA, 4)
        self.assertTrue(self.evaluate(high, [0, 1])["pass"])
        self.assertEqual(self.evaluate(high, "1")["source_quote"], "结果有差异。")
        self.assertFalse(self.evaluate(dict(high, speech=2), 0)["pass"])
        self.assertFalse(self.evaluate(dict.fromkeys(judge.CRITERIA, 3), 0)["pass"])
        for invalid in [[], [3], True, "-1"]:
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                self.evaluate(high, invalid)

    def test_independent_review_checks_draft_evidence_and_scores(self):
        script = "他先等绿灯。"
        row = dict(sha256=judge.hashlib.sha256(script.encode()).hexdigest(), reviewer="editor",
                   source_quote="绿灯", script_quote="等绿灯", explanation="还原等待绿灯的步骤。",
                   scores=dict.fromkeys(judge.CRITERIA,4))
        self.assertTrue(judge.check_second_review(row, "绿 灯亮了。", script))
        self.assertFalse(judge.check_second_review(dict(row, scores=dict(row["scores"], accuracy=1)), "绿灯亮了。", script))
        for change in [dict(sha256="outdated"), dict(source_quote="红灯"), dict(script_quote="黄灯"), dict(explanation="")]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                judge.check_second_review(dict(row, **change), "绿灯亮了。", script)

    def test_calibration_completeness_and_cache(self):
        with TemporaryDirectory() as temp, redirect_stdout(StringIO()):
            root = Path(temp)
            args = SimpleNamespace(corpus=root/"pages", scripts=root/"scripts", output=root/"scores",
                                   endpoint="localhost", model="fixture", rounds=2, detail="均衡", perspective="第三人称")
            args.corpus.write_text(json.dumps([dict(book="b",group="g",page=1,text="原文。")]), encoding="utf8")
            rows = [dict(book="b",group="g",page=1,round=i,previous="",script="讲稿。") for i in range(2)]
            args.scripts.write_text(json.dumps(rows[0]), encoding="utf8")
            references = {script:good for _, good, _, _, script in judge.CASES}
            def fake(endpoint, model, source, previous, script, perspective, detail, preceding_source=""):
                passed = references.get(script, True)
                return {"pass":passed,"scores":dict.fromkeys(judge.CRITERIA,4 if passed else 1)}
            with patch.object(judge, "review", side_effect=fake):
                self.assertFalse(judge.audit(args))
                args.scripts.write_text("\n".join(map(json.dumps,rows)), encoding="utf8")
                self.assertTrue(judge.audit(args))
            with patch.object(judge, "review", side_effect=AssertionError("unexpected request")):
                self.assertTrue(judge.audit(args))
            with patch.object(judge, "review", return_value={"pass":True,"scores":dict.fromkeys(judge.CRITERIA,4)}):
                args.model = "always-pass"
                self.assertFalse(judge.audit(args))


if __name__ == "__main__":
    unittest.main()
