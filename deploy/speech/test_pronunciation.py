import unittest

from pronunciation import spoken_text


class SpokenForms(unittest.TestCase):
    def check_voices(self, original, expected):
        self.assertEqual(spoken_text(original, "zf_001"), expected)
        self.assertEqual(spoken_text(original, "af_maple"), original)

    def test_polyphonic_chang(self):
        self.check_voices('长三角，长大后穿长大衣。', '常三角，掌大后穿常大衣。')

    def test_bank_and_walk(self):
        self.check_voices('在银行行走，遇到行长。', '在银航形走，遇到航掌。')

    def test_chongqing_and_weight(self):
        self.check_voices('重庆的重量级选手', '崇庆的众量级选手')

    def test_single_county_surname(self):
        self.check_voices('单县，单田芳，单独', '善县，善田芳，单独')

    def test_zeng_and_xie_surnames(self):
        self.check_voices('曾国藩曾经谈到解缙', '增国藩曾经谈到谢缙')

    def test_mixed_technical_terms(self):
        self.check_voices('JVM和CPU调用API', 'Java 虚拟机和中央处理器调用应用程序接口')

    def test_code_in_chinese(self):
        self.check_voices('调用print函数处理bytecode', '调用打印函数处理字节码')

    def test_preserve_identifiers(self):
        self.check_voices('JavaScript、myAPI、API_KEY', 'JavaScript、myAPI、API_KEY')

    def test_signed_percentages(self):
        self.check_voices('负载12.5%，下降-3%', '负载百分之12.5，下降负百分之3')

    def test_remainder_operator(self):
        self.check_voices('7 % 3', '7 取模 3')

    def test_temperature_throughput_time(self):
        self.check_voices('25℃和8MB/s，12ms', '25摄氏度和8兆字节每秒，12毫秒')

    def test_assignment_operator(self):
        self.check_voices('x += 3', 'x 加上并赋值 3')

    def test_comparison_operator(self):
        self.check_voices('x<=25', 'x 小于等于 25')

    def test_square_root_and_product(self):
        self.check_voices('4²，√9，2×3', '4的平方，根号9，2 乘以 3')

    def test_preserve_urls_and_versions(self):
        self.check_voices('https://example.org/API/v1 与 v1.2.3', 'https://example.org/API/v1 与 v1.2.3')


if __name__ == "__main__":
    unittest.main()
