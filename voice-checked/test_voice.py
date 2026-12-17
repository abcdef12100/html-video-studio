import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock
import numpy as np

from verify import RATE, check, confirm_name, load_verified, save_verified, pcm16, words
from voice import Voice, parts, plans, prepare, final_check

class TestVoice(unittest.TestCase):
    def test_strict(self):
        for bad in ("chạm mì", "chạm", "chạm mi mi", "mi chạm", "không chạm mi", ""):
            self.assertTrue(check("Chạm mi.",bad)["differences"])
        self.assertFalse(check("Mặt nạ ba D", "mặt nạ ba đê")["differences"])
        self.assertTrue(check("D","đê")["differences"])

    def test_name(self):
        text = "Đại học Cardiff trên đảo"
        heard = "đại học cadip trên đảo"
        for bad in ("", "Thành phố Cardiff trên đảo", "đại học cardif trên đảo"):
            self.assertTrue(confirm_name(text, heard, bad,"Cardiff")["differences"])
        self.assertTrue(confirm_name(text, heard+" to", text,"Cardiff")["differences"])
        self.assertFalse(confirm_name(text, heard, text,"Cardiff")["differences"])

    def test_text(self):
        source=" ".join(["Bản tin. Hôm nay trời nắng, đẹp."]*80)
        self.assertEqual(words(source), words(" ".join(parts(source, 120))))
        with self.assertRaises(ValueError):
            plans("Đèn sáng", {"text":"Đèn"})
        for req in ({"scenes":[]},{"text":" "},{"scenes":[{"text":"x","pause":-1}]}):
            with self.assertRaises(ValueError):
                prepare(req)

    def test_bad_audio(self):
        for samples in (np.zeros(4000),np.array([float("nan")]*4000),np.ones((4000,2))):
            with self.assertRaises(ValueError):
                pcm16(samples)

    def test_cache(self):
        samples=np.full(4000, 101, dtype="int16")
        with tempfile.TemporaryDirectory() as td:
            d=Path(td)
            with self.assertRaises(ValueError):
                save_verified(d,"x",samples,dict(source="Giấc ngủ", heard="Giấc mơ"))
            record=dict(source="Giấc ngủ", **check("Giấc ngủ","giấc ngủ"))
            save_verified(d,"x",samples,record)
            self.assertIsNone(load_verified(d,"x","Giấc mơ"))
            self.assertIsNotNone(load_verified(d,"x","Giấc ngủ"))
            (d/"x.wav").write_bytes(b"broken")
            self.assertIsNone(load_verified(d,"x","Giấc ngủ"))

    def test_retry_and_reuse(self):
        with tempfile.TemporaryDirectory() as td:
            d=Path(td)
            engine=Voice(d,d,d)
            engine.tts=Mock()
            engine.tts.infer.return_value=np.ones(4000,dtype="float32")*.05
            engine.rec=Mock()
            engine.rec.read.side_effect=["tắt đèn","mất","kéo rèm","không đúng","vẫn sai"]
            scenes=prepare({"scenes":[{"text":"Tắt đèn","pause":.1},{"text":"Kéo rèm"}]})
            audio, reports=engine.render(scenes,{},2)
            self.assertEqual(len(reports[1]["trials"]),2)
            self.assertEqual(reports[1]["start_sample"],4000+RATE//10)
            self.assertEqual(engine.tts.infer.call_count,3)
            self.assertTrue(all(r["cached"] for r in engine.render(scenes,{},2)[1]))
            self.assertTrue(engine.segment("Mở cửa",{},2)[1]["differences"])
            self.assertEqual(len(list(d.glob("*.wav"))),2)
            # The complete MP3 may disagree with the checked parts.
            (d/"mock.mp3").write_bytes(b"test")
            engine.rec.read.side_effect=["tắt đèn kéo","tắt đèn kéo rèm"]
            self.assertTrue(final_check(engine,reports,d/"mock.mp3",audio)["differences"])
            self.assertFalse(final_check(engine,reports,d/"mock.mp3",audio)["differences"])
            self.assertTrue(final_check(engine,reports,d/"mock.mp3",audio)["cached"])

if __name__=="__main__":
    unittest.main()
