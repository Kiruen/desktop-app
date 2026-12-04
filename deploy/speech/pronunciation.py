"""Mandarin spoken forms. Only speech requests pass through these rules."""
import re

# Use unambiguous homophones supported by the installed Kokoro Mandarin lexicon.
# Context is matched longest first. Each entry is local to its named phrase.
PHRASES = {
    "长三角": "常三角", "长江": "常江", "长城": "常城", "长春": "常春",
    "长大衣": "常大衣", "长大后": "掌大后", "长大了": "掌大了",
    "银行行长": "银航航掌", "银行": "银航", "行长": "航掌", "行走": "形走",
    "重庆": "崇庆", "重量": "众量", "单县": "善县", "单田芳": "善田芳",
    "曾国藩": "增国藩", "解缙": "谢缙", "乐谱": "悦谱",
}
TERMS = {"JVM": "Java 虚拟机", "CPU": "中央处理器", "GPU":"图形处理器", "API": "应用程序接口",
         "bytecode": "字节码", "print": "print", "RAM": "随机存取存储器", "HTTP":"超文本传输协议"}
UNITS = {"MHz":"兆赫兹", "GHz":"吉赫兹", "kHz":"千赫兹", "Hz":"赫兹", "GB":"吉字节", "MB":"兆字节",
         "KB":"千字节", "TB":"太字节", "ms":"毫秒", "μs":"微秒", "µs":"微秒", "ns":"纳秒",
         "km":"千米", "cm":"厘米", "mm":"毫米", "kg":"千克", "°C":"摄氏度", "℃":"摄氏度",
         "°F":"华氏度","°":"度", "s":"秒", "m":"米", "g":"克", "V":"伏特", "mA":"毫安"}
OPERATORS = {"+=":"加上并赋值", "-=":"减去并赋值", "*=":"乘以并赋值", "/=":"除以并赋值",
             "==":"等于", "!=":"不等于", "≠":"不等于", "<=":"小于等于", ">=":"大于等于",
             "≤":"小于等于", "≥":"大于等于", "&&":"并且", "||":"或者", "=":"等于",
             "+":"加", "*":"乘以", "×":"乘以", "÷":"除以", "±":"加减", "<":"小于", ">":"大于"}
def alternatives(items):
    return "|".join(re.escape(k) for k in sorted(items,key=len,reverse=True))

# Leave URLs, version identifiers, paths and names such as JavaScript or API_KEY alone.
PROTECTED = re.compile(r"https?://[^\s，。！？；、]+|(?:[A-Za-z]:\\|(?<![A-Za-z0-9])/)[A-Za-z0-9._/-]+|(?<![A-Za-z0-9])v?\d+\.\d+\.\d+(?:\.\d+)*")
NUMBER = r"\d+(?:\.\d+)?"
PHRASE = re.compile(alternatives(PHRASES))
TERM = re.compile(r"(?<![a-zA-Z0-9_])(?:" + alternatives(TERMS) + r")(?![a-zA-Z0-9_])")
UNIT = re.compile(r"(" + NUMBER + r")\s*(" + alternatives(UNITS) + r")(/s)?(?![A-Za-z0-9_/])")
PERCENT = re.compile(r"(?<![A-Za-z0-9.])([−-]?)(" + NUMBER + r")\s*[%％](?!\s*[0-9A-Za-z_(])")
OP = re.compile(r"(?<=[0-9A-Za-z_)])\s*(" + alternatives(OPERATORS) + r")\s*(?=[0-9A-Za-z_(])")


def normalize_piece(text):
    text = re.sub(r"(?<![A-Za-z0-9_])print(?=\s*函数)", "打印", text)
    text = re.sub(r"(?<=[0-9A-Za-z])²", "的平方", text)
    text = re.sub(r"(?<=[0-9A-Za-z])³", "的立方", text)
    text = re.sub(r"√(?=\d)", "根号", text)
    text = text.replace("π", "圆周率")
    text = PERCENT.sub(lambda m: ("负" if m[1] else "") + "百分之" + m[2], text)
    text = re.sub(r"(?<=[0-9A-Za-z_)])\s*%\s*(?=[0-9A-Za-z_(])", " 取模 ", text)
    text = re.sub(r"(?<=\d)\s*\^\s*2(?!\d)", "的平方", text)
    text = re.sub(r"(?<=\d)\s*\^\s*3(?!\d)", "的立方", text)
    text = OP.sub(lambda m: " " + OPERATORS[m[1]] + " ", text)
    text = UNIT.sub(lambda m: m[1]+UNITS[m[2]]+("每秒" if m[3] else ""), text)
    text = TERM.sub(lambda m: TERMS[m[0]],text)
    text = PHRASE.sub(lambda m: PHRASES[m[0]],text)
    return re.sub(r"(?<=[A-Za-z])(?=[\u3400-\u9fff])|(?<=[\u3400-\u9fff])(?=[A-Za-z])", " ", text)


def spoken_text(text, voice):
    if not voice.startswith("z"):
        return text
    pieces=[]
    end=0
    for match in PROTECTED.finditer(text):
        pieces.extend([normalize_piece(text[end:match.start()]),match[0]])
        end=match.end()
    pieces.append(normalize_piece(text[end:]))
    return "".join(pieces)
