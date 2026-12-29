"""LaTeX habits met in arXiv papers that once crashed the converter or lost text: python3 tests/check_patterns.py
Each case is a small paper; what must be in its page, and what must not (a few seconds each, run side by side)."""
import json, re, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import epsilon_library as lib

HEAD = "\\documentclass{article}\\usepackage{amsmath,graphicx,hyperref}%s\\begin{document}\n%s\n\\end{document}\n"
BIB = "\\begin{thebibliography}{9}%s\\end{thebibliography}"
# name: (preamble, body, texts the page must hold, texts it must not, displayed formulas, headings, other files)
CASES = {
    "shortcuts from the paper's own .sty": ("\\usepackage{mine}", "\\be\\label{a} \\begin{gathered} \\left(\\begin{array}{c} x \\end{array}\\right) \\end{gathered} \\ee See (\\ref{a}).",
        ["(1)"], ["gathered"], 1, 0, {"mine.sty": "\\def\\be{\\begin{equation}}\\def\\ee{\\end{equation}}"}),
    "an array outside a formula": ("", "Text \\begin{array}{c} x \\end{array} goes on.", ["goes on"], ["begin{array}"], 1, 0, {}),
    "\\def with delimiters": ("\\def\\be#1\\ee{\\begin{align}#1\\end{align}}", "One \\be x=1 \\label{a} \\ee two \\be y=2 \\ee three (\\ref{a}).",
        ["One", "two", "three (1)"], ["\\ee"], 2, 0, {}),
    "\\r saved, changed, put back": ("\\let\\ring\\r \\def\\r{\\right)}", "$\\left( x \\r$ \\let\\r\\ring " + BIB % "\\bibitem{b} J. Bl{\\r{a}}b\\\"ack.", ["Bl\u00e5b\u00e4ck"], [], 0, 0, {}),
    "headings by a macro": ("\\newcommand{\\sectiono}[1]{\\section{#1}\\setcounter{equation}{0}}", "\\sectiono{First} a \\sectiono{Second} b", ["First", "Second"], [], 0, 2, {}),
    "such a macro defined in the body": ("", "\\newcommand{\\newsec}[1]{\\section{#1}}\\def\\be{\\begin{equation}}\\def\\ee{\\end{equation}} \\newsec{Only} \\be x \\ee", ["Only"], ["#1"], 1, 1, {}),
    "headings in a group": ("", "{\\small\\color{blue} \\section{Inside} text \\paragraph{Run in.} more}", ["Inside", "Run in."], [], 0, 1, {}),
    "headings in a macro's argument": ("\\newcommand{\\new}[1]{\\textcolor{red}{#1}}", "\\new{\\section{Added} text}", ["Added", "text"], ["red"], 0, 1, {}),
    "text a macro drops stays dropped": ("\\newcommand{\\ignore}[1]{}", "Kept. \\ignore{\\section{Old} gone}", ["Kept."], ["Old", "gone"], 0, 0, {}),
    "the bibliography in a group": ("", "\\cite{b} \\bibliographystyle{plain}\n{\\small \\bibliography{refs}}", ["A title"], [], 0, 0,
        {"refs.bib": "@article{b, author={A. Author}, title={A title}, journal={J}, year={2020}}"}),
    "a % in an address": ("", "\\cite{b} " + BIB % "\\bibitem{a} One, \\url{https://x.org/a%20b}.\n\\bibitem{b} Two.", ["a%20b", "Two."], ["bibitem"], 0, 0, {}),
    "a reference left open": ("", BIB % "\\bibitem{a} One {\\it open.\n\\bibitem{b} Two.}", ["One", "Two."], ["bibitem"], 0, 0, {}),
    "revtex's older reference macros": ("", BIB % "\\bibitem{a} \\BibitemOpen A. One, \\Doi{10.1/x_2}{\\emph{Book}}\\BibitemShut{NoStop}\\bibAnnoteFile{NoStop}{a}",
        ["A. One, Book"], ["NoStop", "10.1/"], 0, 0, {}),
    "a number set, then a list": ("", "{\\hbadness=10000\n\\begin{itemize}\\item one \\item two\\end{itemize}}", ["<li>"], ["10000", "itemize"], 0, 0, {}),
    "empheq": ("\\usepackage{empheq}", "\\begin{empheq}[box=\\fbox]{align} x&=1 \\label{a}\\end{empheq} (\\ref{a})", ["(1)"], ["empheq", "fbox"], 1, 0, {}),
    "lengths are no text": ("", "a\\rule[-1ex]{0pt}{3.5em} b \\fontsize{12}{14}\\selectfont c \\begin{tabular}{|c|}\\hline x \\\\ \\hline\\end{tabular}", ["a"], ["3.5em", "0pt", "14"], 0, 0, {}),
    "a box kept and used": ("\\newsavebox{\\panel}", "\\sbox{\\panel}{the panel} Here: \\usebox{\\panel}.", ["Here: the panel"], [], 0, 0, {}),
    "an included file that ends early": ("", "\\input{one} \\section{Two}\\label{t} See \\ref{t}.", ["See 2."], ["never"], 0, 2,
        {"one.tex": "\\section{One} text\n\\endinput\nnever read"}),
    "a title page by hand, its title in two lines": ("", "\\begin{titlepage}\\begin{center}{\\large \\bf\nBounds on\\\\ potentials}\n\\vskip 1cm\n{\\bf A. One$^1$, B. Two$^2$, \\\\ C. Three$^1$}\n\\end{center}\\begin{abstract}Abs.\\end{abstract}\\end{titlepage}\\section{I} x",
        ["Bounds on", "potentials", "Three", "Abs."], [], 0, 1, {}),
}


def run(case):
    name, (pre, body, has, hasnt, displays, heads, files) = case
    with tempfile.TemporaryDirectory() as d:
        d = Path(d)
        for f, t in files.items():
            (d / f).write_text(t)
        (d / "main.tex").write_text(HEAD % (pre, body))
        r = subprocess.run([sys.executable, str(ROOT / "epsilon_convert.py"), str(d / "main.tex"), "-o", str(d / "out"), "--no-math", "-q",
                            "--fallback-title", "T", "--fallback-authors", "A. One; B. Two; C. Three"], capture_output=True, text=True)
        if r.returncode:
            return name, ["crashed: " + (r.stderr.strip().splitlines() or ["?"])[-1]]
        doc = json.loads((d / "out" / "paper.json").read_text())
    page, bad = doc["body"], []
    text = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", page))
    bad += ["missing: " + t for t in has if t not in (page if t.startswith("<") else text)]
    bad += ["should not be there: " + t for t in hasnt if t in text]
    n = sum(m["display"] for m in doc["math"]["items"])
    bad += ["%d displayed formulas, not %d" % (n, displays)] if n != displays else []
    bad += ["%d headings, not %d" % (len(doc["headings"]), heads)] if len(doc["headings"]) != heads else []
    bad += ["warned: " + w for w in doc["warnings"] if "could not be read" in w]
    return name, bad


def latex209():
    """LaTeX 2.09's \\documentstyle, with a style file of the paper's own among its options."""
    with tempfile.TemporaryDirectory() as d:
        d = Path(d)
        (d / "mine.sty").write_text("\\def\\be{\\begin{equation}}\\def\\ee{\\end{equation}}")
        (d / "old.tex").write_text("\\documentstyle[12pt,mine]{article}\\begin{document}\\hsize=4in One \\be x \\label{a}\\ee and (\\ref{a}).\\end{document}")
        tex = lib.main_tex(d)
        r = subprocess.run([sys.executable, str(ROOT / "epsilon_convert.py"), str(tex), "-o", str(d / "out"), "--no-math", "-q"], capture_output=True, text=True)
        page = json.loads((d / "out" / "paper.json").read_text())["body"] if r.returncode == 0 else r.stderr
    return "\\documentstyle", [] if "and (<a" in page and ">1</a>)" in page and "4in" not in page else ["wrong: " + page[-400:]]


def split_source():
    """\\documentclass in a file the paper takes in: the paper is found all the same."""
    with tempfile.TemporaryDirectory() as d:
        (Path(d) / "preamble.tex").write_text("\\documentclass{article}\n")
        (Path(d) / "paper.tex").write_text("\\input{preamble}\n\\begin{document}x\\end{document}")
        got = lib.main_tex(d)
        return "\\documentclass in an \\input file", [] if got and got.name == "paper.tex" else ["not found: %s" % got]


def harvmac_names():
    """A reference named as a macro the paper has already, and an abstract that starts after a \\medskip."""
    import harvmac
    got = harvmac.harvmac_to_latex("\\input harvmac\n\\def\\gs{g_s}\n\\Title{x}{\\centerline{T}}\n\\centerline{A. One}\n\\medskip\nIn the "
                                   "context of it.\n\\Date{1/06}\n\\newsec{I}\nSmall $\\gs$. See \\ref\\gs{M. Green.} and \\refs{\\gs}.\n\\listrefs\n\\bye")
    got = got if isinstance(got, str) else got[0]
    want = ["\\def\\gs{g_s}", "$\\gs$", "\\cite{gsref} and \\cite{gsref}", "\nIn the context"]
    return "harvmac: a macro's name used again, an abstract after a skip", ["missing: " + w for w in want if w not in got]


with ThreadPoolExecutor(6) as ex:
    results = list(ex.map(run, CASES.items())) + [split_source(), harvmac_names(), latex209()]
for name, bad in results:
    print("ok  " if not bad else "FAIL", name, *("\n       " + b for b in bad))
failed = sum(bool(b) for _, b in results)
print("%d ok, %d FAIL" % (len(results) - failed, failed))
sys.exit(bool(failed))
