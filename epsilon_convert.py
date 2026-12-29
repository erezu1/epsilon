#!/usr/bin/env python3
"""epsilon_convert: turn a LaTeX article into an Epsilon document, the paper as data.

    python3 epsilon_convert.py paper.tex                      # writes the folder paper.l2m/ next to paper.tex
    python3 epsilon_convert.py paper.tex --html paper.html    # ... and a one-file page to read it
    python3 epsilon_render.py paper.l2m -o paper.html          # the page, later, without LaTeX
    python3 epsilon_viewer.py build site paper.l2m ...         # a site with a library of documents

The document (see DOCUMENT.md) holds the paper's HTML, its numbering, its formulas as TeX and its
figures, with no viewer code. How it looks and what the reading bar offers come from viewer/
(theme.json, theme.css, viewer.js, nav.js), which reads the document in the browser.

How it works
  1. The source is read, \\input/\\include files are inlined and comments removed.
  2. Hidden \\label commands are added to every numbered object (sections, equations and
     equation rows, theorem-like environments, captions). This copy is compiled with
     pdflatex (+ bibtex) in a temporary directory, so every number in the document is the
     number LaTeX itself prints. LaTeX is used for nothing else.
  3. The body is converted to HTML. Macros, theorem environments and \\graphicspath are
     read from the preamble. Formulas are kept as TeX, and drawn once with MathJax in node
     (render_math.js) into math.json, so a viewer does not have to draw them.

Requirements: python3 (standard library only), a TeX installation (pdflatex, bibtex),
node, and `npm install` run once in this folder. Optional: pdftoppm (PDF figures).
"""

import argparse
import base64
import datetime
import hashlib
import html
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import unicodedata
from pathlib import Path

HERE = Path(__file__).resolve().parent
AUTO = "l2m-auto-"
__version__ = "0.7"
DOC_FORMAT = "l2m-doc"   # the document this tool writes (see DOCUMENT.md)
DOC_VERSION = 1

VERB_ENVS = ("verbatim", "verbatim*", "Verbatim", "lstlisting", "minted", "comment", "BVerbatim", "alltt")
SINGLE_MATH = ("equation", "equation*", "displaymath", "multline", "multline*", "math")
ROW_MATH = ("align", "gather", "eqnarray", "flalign", "alignat", "xalignat", "xxalignat")
INNER_MATH = ("array", "matrix", "pmatrix", "bmatrix", "Bmatrix", "vmatrix", "Vmatrix", "smallmatrix", "aligned",
              "alignedat", "gathered", "split", "cases", "dcases")          # (only ever inside a formula)
ROW_SEP = r"\\\\\*?(?:\s*\[[^\]]*\])?"
FLOATS = ("figure", "figure*", "table", "table*", "wrapfigure", "wraptable", "sidewaysfigure",
          "sidewaystable", "subfigure", "subtable", "SCfigure", "margintable", "marginfigure")
LISTS = ("itemize", "enumerate", "description", "compactitem", "compactenum", "compactdesc",
         "inparaenum", "asparaenum", "itemize*", "enumerate*", "description*")
TABULARS = ("tabular", "tabular*", "tabularx", "tabulary", "longtable", "longtable*", "supertabular")
TRANSPARENT = ("ruledtabular", "scalebox", "small", "addmargin", "adjustwidth", "keywords",
               "minipage", "adjustbox", "landscape", "multicols", "multicols*", "subequations",
               "spacing", "singlespace", "onehalfspace", "doublespace", "sloppypar", "appendices",
               "small", "footnotesize", "scriptsize", "tiny", "normalsize", "large", "Large", "LARGE",
               "huge", "Huge", "raggedright", "raggedleft", "samepage", "frame", "otherlanguage",
               "hyphenrules", "linenomath", "linenomath*", "widetext", "fullwidth", "savenotes",
               "threeparttable", "tablenotes", "resizebox", "scope", "document", "abstract*")
PICTURES = ("tikzpicture", "pgfpicture", "picture", "pspicture", "circuitikz", "feynman",
            "fmfgraph", "fmfgraph*", "axis", "asy")

DEFAULT_THMS = {
    "theorem": ("Theorem", "plain"), "thm": ("Theorem", "plain"), "lemma": ("Lemma", "plain"),
    "lem": ("Lemma", "plain"), "proposition": ("Proposition", "plain"), "prop": ("Proposition", "plain"),
    "corollary": ("Corollary", "plain"), "cor": ("Corollary", "plain"), "conjecture": ("Conjecture", "plain"),
    "claim": ("Claim", "plain"), "fact": ("Fact", "plain"), "hypothesis": ("Hypothesis", "plain"),
    "assumption": ("Assumption", "plain"), "observation": ("Observation", "plain"),
    "definition": ("Definition", "definition"), "defn": ("Definition", "definition"),
    "example": ("Example", "definition"), "exercise": ("Exercise", "definition"),
    "problem": ("Problem", "definition"), "question": ("Question", "definition"),
    "remark": ("Remark", "remark"), "rem": ("Remark", "remark"), "note": ("Note", "remark"),
    "notation": ("Notation", "remark"),
}

FORMAT = {
    "emph": ("<em>", "</em>"), "textit": ("<em>", "</em>"), "textsl": ("<em>", "</em>"),
    "textbf": ("<strong>", "</strong>"), "texttt": ("<code>", "</code>"),
    "textsc": ('<span class="sc">', "</span>"), "textrm": ("", ""), "textsf": ("", ""),
    "textnormal": ("", ""), "textup": ("", ""), "textmd": ("", ""), "underline": ("<u>", "</u>"),
    "uline": ("<u>", "</u>"), "textsuperscript": ("<sup>", "</sup>"), "textsubscript": ("<sub>", "</sub>"),
    "mbox": ("", ""), "hbox": ("", ""), "vbox": ("", ""), "vtop": ("", ""), "text": ("", ""), "enquote": ("\u201c", "\u201d"),
    "mathrm": ("", ""), "textup": ("", ""), "nolinkurl": ("<code>", "</code>"), "fbox": ("", ""),
    "smash": ("", ""), "rlap": ("", ""), "llap": ("", ""), "clap": ("", ""), "acro": ("", ""), "ac": ("", ""), "acs": ("", ""),
    "sout": ("<s>", "</s>"), "st": ("<s>", "</s>"), "subcaption": ("", ""),
    "caps": ('<span class="sc">', "</span>"), "textcircled": ("(", ")"),
    "centerline": ("", ""), "leftline": ("", ""), "rightline": ("", ""), "shortstack": ("", ""),
    "makecell": ("", ""), "mathit": ("<em>", "</em>"), "mathbf": ("<strong>", "</strong>"),
}
DECLS = {
    "bf": ("<strong>", "</strong>"), "bfseries": ("<strong>", "</strong>"), "it": ("<em>", "</em>"),
    "itshape": ("<em>", "</em>"), "em": ("<em>", "</em>"), "sl": ("<em>", "</em>"),
    "slshape": ("<em>", "</em>"), "tt": ("<code>", "</code>"), "ttfamily": ("<code>", "</code>"),
    "sc": ('<span class="sc">', "</span>"), "scshape": ('<span class="sc">', "</span>"),
    "rm": ("", ""), "rmfamily": ("", ""), "sf": ("", ""), "sffamily": ("", ""), "upshape": ("", ""),
    "mdseries": ("", ""), "normalfont": ("", ""),
}
SIZES = ("tiny", "scriptsize", "footnotesize", "small", "normalsize", "large", "Large", "LARGE",
         "huge", "Huge")
IGNORE0 = ("begingroup", "endgroup", "ignorespacesafterend", "ignorespaces", "long", "global", "EnsureStandardFontEncoding", "ClearShipoutPicture",
           "sloppy", "raggedbottom", "flushbottom", "noindent", "bigbreak", "medbreak", "smallbreak",
           "medskip", "smallskip", "bigskip", "noindent", "indent", "centering", "raggedright",
           "raggedleft", "newpage", "clearpage", "cleardoublepage", "pagebreak", "nopagebreak",
           "linebreak", "nolinebreak", "protect", "relax", "hfill", "vfill", "hfil", "vfil", "null",
           "leavevmode", "sloppy", "fussy", "qedhere", "xspace", "ignorespaces", "unskip",
           "FloatBarrier", "phantomsection", "frenchspacing",
           "nonfrenchspacing", "selectfont", "strut", "mathstrut", "break", "allowbreak", "nobreak",
           "onecolumn", "twocolumn", "balance", "normalcolor", "boldmath", "unboldmath", "hline",
           "endinput", "tableofcontents", "listoffigures", "listoftables", "printindex", "maketitle",
           "appendix", "notoc", "toccontinuoustrue", "fi", "else", "iffalse", "iftrue", "normalsize",
           # plain TeX's page making (harvmac papers and the like): nothing on a screen
           "goodbreak", "eject", "supereject", "midinsert", "topinsert", "pageinsert", "endinsert", "filbreak",
           "noblackbox", "nopagenumbers", "magstep", "magstephalf",
           "allowdisplaybreaks", "ContinuedFloat", "hrule", "ifhmode", "ifvmode", "center", "suppressfloats",
           "flushleft", "flushright", "phantomsubcaption", "compress", "onehalfspacing",
           "singlespacing", "doublespacing", "makeatletter", "makeatother", "flushcolumns", "justifying", "tabularnewline")
# plain TeX's lengths, set with = (\epsfxsize=3in, \baselineskip=16pt plus 2pt): the setting skipped
DIMS = ("magnification", "epsfxsize", "epsfysize", "baselineskip", "leftskip", "rightskip", "parindent", "parskip", "hsize", "vsize", "textwidth", "linewidth", "columnwidth", "textheight",
        "hoffset", "voffset", "abovedisplayskip", "belowdisplayskip", "footskip", "topskip", "lineskip",
        "lineskiplimit", "hfuzz", "vfuzz", "overfullrule", "parfillskip", "jot", "mathsurround", "emergencystretch", "unitlength")
# and its whole numbers (\tolerance=1000), which take no unit
NUMBERS = ("clubpenalty", "widowpenalty", "displaywidowpenalty", "brokenpenalty", "interfootnotelinepenalty", "interlinepenalty",
           "hyphenpenalty", "exhyphenpenalty", "binoppenalty", "relpenalty", "predisplaypenalty", "postdisplaypenalty",
           "penalty", "tolerance", "pretolerance", "looseness", "hbadness", "vbadness")
IGNORE1 = ("vspace", "tikzsetnextfilename", "vspace*", "pagestyle", "thispagestyle", "index", "glossary", "hypersetup",
           "enlargethispage", "graphicspath", "setcitestyle", "captionsetup", "bibliographystyle", "nocite",
           "pagenumbering",
           "markboth", "markright", "linespread", "nomenclature", "addcontentsline", "phantom",
           "hphantom", "vphantom", "color", "urlstyle", "hyphenation", "setstretch", "input",
           "include", "includeonly", "arxivnumber", "preprint", "pacs", "subjclass", "noalign",
           "twocolumngrid", "onecolumngrid", "affiliationnote",
           "fontencoding", "fontfamily", "fontseries", "fontshape", "mathversion", "newsavebox", "arrayrulecolor", "rowcolor", "hhline", "orcid", "addvspace", "needspace",
           "Needspace", "allowdisplaybreaks*", "pdfbookmark", "bookmarksetup", "sisetup", "tcbset", "usetikzlibrary",
           "orcidlink", "includepdf", "AddToShipoutPicture", "AddToShipoutPictureBG", "thispagestyle")
IGNORE2 = ("fontsize", "addtocontents", "crefalias", "settowidth", "settoheight", "settodepth", "addtolength", "setcounter", "addtocounter", "numberwithin", "setuptodonotes")
TWO_ARGS = ("parbox", "raisebox", "scalebox", "textcolor", "colorbox", "rotatebox", "foreignlanguage", "href", "hyperlink", "hypertarget")
# what sets pictures up (TikZ styles, colours, lengths), with its number of arguments: it has no text of its own, and
# the body's is given to LaTeX, with the body's definitions and in their order, before the pictures it draws
PIC_SETUP = {"tikzset": 1, "pgfplotsset": 1, "pgfkeys": 1, "tikzfeynmanset": 1, "usetikzlibrary": 1,
             "usepgfplotslibrary": 1, "pgfdeclarelayer": 1, "pgfsetlayers": 1, "newlength": 1, "setlength": 2,
             "colorlet": 2, "pgfmathsetmacro": 2, "pgfmathtruncatemacro": 2, "pgfmathsetlengthmacro": 2,
             "definecolor": 3, "pgfmathdeclarefunction": 3, "makeatletter": 0, "makeatother": 0}
SYMBOLS = {
    "S": "\u00a7", "P": "\u00b6", "lq": "\u2018", "rq": "\u2019", "dag": "\u2020", "ddag": "\u2021", "copyright": "\u00a9",
    "pounds": "\u00a3", "ldots": "\u2026", "dots": "\u2026", "textellipsis": "\u2026", "cdots": "\u22ef",
    "LaTeX": "LaTeX", "TeX": "TeX", "LaTeXe": "LaTeX2\u03b5", "BibTeX": "BibTeX",
    "textbackslash": "\\", "textasciitilde": "~", "textasciicircum": "^", "textbar": "|",
    "textless": "&lt;", "textgreater": "&gt;", "textendash": "\u2013", "textemdash": "\u2014",
    "textquoteleft": "\u2018", "textquoteright": "\u2019", "textquotedblleft": "\u201c",
    "textquotedblright": "\u201d", "ss": "\u00df", "ae": "\u00e6", "AE": "\u00c6", "oe": "\u0153",
    "OE": "\u0152", "aa": "\u00e5", "AA": "\u00c5", "o": "\u00f8", "O": "\u00d8", "l": "\u0142",
    "L": "\u0141", "i": "\u0131", "j": "\u0237", "quad": "\u2003", "qquad": "\u2003\u2003",
    "textdegree": "\u00b0", "euro": "\u20ac", "textregistered": "\u00ae", "texttrademark": "\u2122",
    "checkmark": "\u2713", "textbullet": "\u2022", "textperiodcentered": "\u00b7", "slash": "/",
    "textsection": "\u00a7", "enspace": "\u2002", "thinspace": "\u2009", "nobreakspace": "\u00a0",
    "textunderscore": "_", "textdollar": "$", "guillemotleft": "\u00ab", "guillemotright": "\u00bb",
    "textquotesingle": "'", "textminus": "\u2212", "textpm": "\u00b1", "texttimes": "\u00d7",
    "bysame": "\u2014\u2014\u2014", "bibrangedash": "\u2013", "bibdatedash": "\u2013", "bibinitperiod": ".", "bibinitdelim": "\u00a0",
    "bibnamedelima": " ", "bibnamedelimb": " ", "bibnamedelimc": " ", "bibnamedelimd": " ", "bibnamedelimi": " ",
    "bibinithyphendelim": ".-", "bibrangessep": ", ",
    "textmu": "\u00b5", "dh": "\u00f0", "DH": "\u00d0", "th": "\u00fe", "TH": "\u00de",
}
_GK = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega".split()
GREEK_TEXT = {}
for _n, _name in enumerate(_GK):
    _lo = chr(0x3B1 + _n + (1 if _n >= 17 else 0))      # skip final sigma U+03C2
    GREEK_TEXT["text" + _name] = _lo
    GREEK_TEXT["text" + _name.capitalize()] = chr(ord(_lo) - 0x20)
GREEK_TEXT["textvarsigma"] = "\u03c2"
ACCENTS = {"'": "\u0301", "`": "\u0300", "^": "\u0302", '"': "\u0308", "~": "\u0303", "=": "\u0304",
           ".": "\u0307", "u": "\u0306", "v": "\u030c", "H": "\u030b", "c": "\u0327", "k": "\u0328",
           "r": "\u030a", "b": "\u0331", "d": "\u0323", "t": "\u0361"}
CONTROL = {" ": " ", ",": "\u2009", ";": " ", ":": " ", "!": "", "-": "", "/": "", "@": "",
           "%": "%", "&": "&amp;", "#": "#", "$": "$", "_": "_", "{": "{", "}": "}", "|": "\u2016",
           "\n": " ", "\t": " "}
REF_KINDS = {"equation": ("Equation", "eq."), "section": ("Section", "section"),
             "subsection": ("Section", "section"), "subsubsection": ("Section", "section"),
             "chapter": ("Chapter", "chapter"), "appendix": ("Appendix", "appendix"),
             "figure": ("Figure", "fig."), "table": ("Table", "table"), "item": ("Item", "item"),
             "footnote": ("Footnote", "footnote"), "part": ("Part", "part")}


class ParseError(Exception):
    pass


CMD_RE = re.compile(r"\\([A-Za-z@]+)(\*?)")
BEGIN_RE = re.compile(r"\\begin\s*\{([^}]*)\}")
BEGIN_ANY = re.compile(r"\\begin\s*\{")
END_ANY = re.compile(r"\\end\s*\{")
SECT_RE = re.compile(r"\\(part|chapter|section|subsection|subsubsection)(\*?)(?![A-Za-z])")
CAPTION_RE = re.compile(r"\\caption(?![A-Za-z])")
LABEL_AT = re.compile(r"\s*\\label\s*\{([^}]*)\}")
BLANK_RE = re.compile(r"\n[ \t]*\n\s*")


# --------------------------------------------------------------------------- parsing helpers
def skip_ws(s, i, newlines=True):
    chars = " \t\n" if newlines else " \t"
    while i < len(s) and s[i] in chars:
        i += 1
    return i


def match_brace(s, i):
    """s[i] == '{'. Return the index just after the matching '}'."""
    depth = 0
    j = i
    n = len(s)
    while j < n:
        c = s[j]
        if c == "\\":
            j += 2
            continue
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return j + 1
        j += 1
    raise ParseError("unbalanced braces near: " + s[i:i + 80].replace("\n", " "))


def balanced(s):
    """Whether the braces of S pair up."""
    depth = 0
    for m in re.finditer(r"\\.|[{}]", s, re.S):
        depth += {"{": 1, "}": -1}.get(m.group(0), 0)
        if depth < 0:
            return False
    return depth == 0


def read_group(s, i, newlines=True):
    """Read a {...} group starting at i (after whitespace). Returns (content, end) or (None, i)."""
    j = skip_ws(s, i, newlines)
    if j >= len(s) or s[j] != "{":
        return None, i
    k = match_brace(s, j)
    return s[j + 1:k - 1], k


def tikz_end(s, i):
    """The end of a \\tikz call whose options start at s[i]: \\tikz[...]{...}, or \\tikz[...] and one command up to
    its ';' (brackets and braces in it counted)."""
    o, i = read_opt(s, i)
    j = skip_ws(s, i)
    if j < len(s) and s[j] == "{":
        try:
            return match_brace(s, j)
        except ParseError:
            return None
    depth = 0
    while j < len(s):
        c = s[j]
        if c == "\\":
            j += 2
            continue
        if c in "{[":
            depth += 1
        elif c in "}]":
            depth -= 1
            if depth < 0:
                return None
        elif c == ";" and depth == 0:
            return j + 1
        j += 1
    return None


def find_env_end(s, env, i):
    """The end (after \\end{ENV}) of the environment whose body starts at i, nested ones counted."""
    pat = re.compile(r"\\(begin|end)\s*\{%s\}" % re.escape(env))
    depth = 1
    for m in pat.finditer(s, i):
        depth += 1 if m.group(1) == "begin" else -1
        if depth == 0:
            return m.end()
    return None


def read_arg(s, i):
    """A braced group or a single token (for macro arguments and accents)."""
    j = skip_ws(s, i)
    if j >= len(s):
        return "", j
    if s[j] == "{":
        return read_group(s, j)
    if s[j] == "\\":
        m = re.match(r"\\([A-Za-z]+|.)", s[j:])
        return m.group(0), j + m.end()
    return s[j], j + 1


def read_delimited(s, i, delims):
    """The arguments of a macro defined with delimiters, \\def\\be#1\\ee{...}: delims is what stands before the first
    argument and after each. Returns (arguments, index after them), or (None, i) where a delimiter is missing."""
    def at(d, k):                                  # (a delimiter that is a command ends where its name does)
        return s.startswith(d, k) and not (re.search(r"\\[A-Za-z]+$", d) and s[k + len(d):k + len(d) + 1].isalpha())
    k = i
    if delims[0]:
        k = skip_ws(s, i)
        if not at(delims[0], k):
            return None, i
        k += len(delims[0])
    args = []
    for d in delims[1:]:
        if not d:
            a, k = read_arg(s, k)
            args.append(a or "")
            continue
        j = k
        while j < len(s) and not at(d, j):
            if s[j] == "{":
                try:
                    j = match_brace(s, j)
                except ParseError:
                    return None, i
            else:
                j += 2 if s[j] == "\\" else 1
        if j >= len(s):
            return None, i
        args.append(s[k:j].strip())
        k = j + len(d)
    return args, k


def read_opt(s, i):
    """Read an optional [...] argument at i (spaces allowed, not newlines)."""
    j = skip_ws(s, i, newlines=False)
    if j < len(s) and s[j] == "[":
        depth = 0
        k = j + 1
        while k < len(s):
            c = s[k]
            if c == "\\":
                k += 2
                continue
            if c == "{":
                depth += 1
            elif c == "}":
                depth -= 1
            elif c == "]" and depth == 0:
                return s[j + 1:k], k + 1
            k += 1
    return None, i


def env_end(s, i, env):
    """i is just after \\begin{env}. Return (start of \\end{env}, index after it)."""
    depth = 1
    pat = re.compile(r"\\(begin|end)\s*\{" + re.escape(env) + r"\}")
    for m in pat.finditer(s, i):
        depth += 1 if m.group(1) == "begin" else -1
        if depth == 0:
            return m.start(), m.end()
    raise ParseError("\\begin{%s} without \\end{%s}" % (env, env))


def split_top_keep(s, pattern):
    """Split s at matches of `pattern` outside braces, $...$ and nested environments.
    Returns [(piece, separator), ...]; the last separator is ''."""
    pat = re.compile(pattern)
    parts = []
    depth = 0
    envd = 0
    math = False
    start = 0
    i = 0
    n = len(s)
    while i < n:
        c = s[i]
        top = depth == 0 and envd == 0 and not math
        if top:
            m = pat.match(s, i)
            if m and m.end() > i:
                parts.append((s[start:i], m.group(0)))
                i = m.end()
                start = i
                continue
        if c == "\\":
            if s.startswith("\\begin", i) and BEGIN_ANY.match(s, i):
                envd += 1
                i += 6
                continue
            if s.startswith("\\end", i) and END_ANY.match(s, i):
                envd -= 1
                i += 4
                continue
            i += 2
            continue
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
        elif c == "$":
            math = not math
        i += 1
    parts.append((s[start:], ""))
    return parts


# the options of a \\documentstyle that are its class's own; the others are packages
CLASS_OPTIONS = {"10pt", "11pt", "12pt", "twoside", "oneside", "twocolumn", "onecolumn", "titlepage", "leqno", "fleqn", "draft", "final",
                 "aps", "prl", "prd", "prb", "pra", "prc", "preprint", "eqsecnum", "tighten", "floats", "amsmath", "amsfonts", "amssymb"}


def modern_class(text, folder):
    r"""LaTeX 2.09's \documentstyle[12pt,epsf]{article}, as \documentclass[12pt]{article} and \usepackage{epsf} (the packages TeX has)."""
    m = re.search(r"(?m)^([^%\n]*)\\documentstyle\s*(?:\[([^\]]*)\])?\s*\{([^{}]*)\}", text)
    if not m or re.search(r"(?m)^[^%\n]*\\documentclass", text):
        return text
    opts = [o.strip() for o in re.sub(r"%[^\n]*", "", m.group(2) or "").split(",") if o.strip()]
    cls = m.group(3).strip()
    rev = cls.startswith("revtex")
    if rev or not (shutil.which("kpsewhich") is None or (folder / (cls + ".cls")).exists() or found_by_tex(cls + ".cls")):
        cls = "revtex4-1" if rev else "article"
    ams = {"amstex": "amsmath", "amssym": "amssymb", "amsmath": "amsmath", "amsfonts": "amsfonts", "amssymb": "amssymb"}
    own = [o for o in opts if o in CLASS_OPTIONS and (rev or (o not in ams and not re.match(r"aps$|pr[a-dl]$|preprint|eqsecnum|tighten|floats", o)))]
    packs = [ams.get(o, o) for o in opts if o not in own]
    packs = [o for o in dict.fromkeys(packs) if (folder / (o + ".sty")).exists() or found_by_tex(o + ".sty")]
    return (text[:m.start()] + m.group(1) + "\\documentclass[%s]{%s}\n" % (",".join(own), cls) +
            "".join("\\usepackage{%s}\n" % o for o in packs) + text[m.end():])


def found_by_tex(name):
    try:
        return subprocess.run(["kpsewhich", name], capture_output=True, timeout=20).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def until_endinput(s):
    """A file taken in, up to its \\endinput: LaTeX reads no further (in one document with the rest, it would stop there)."""
    m = re.search(r"(?m)^(?![^\n]*\\if)[^\n{}]*?\\endinput(?![A-Za-z@])", s)
    return s[:m.end() - len("\\endinput")] + "\n" if m else s


def split_top(s, pattern):
    return [p for p, _ in split_top_keep(s, pattern)]


def strip_comments(text):
    """Remove % comments (LaTeX rules), keeping verbatim-like environments and \\verb intact."""
    out = []
    in_verb = None
    begin_verb = re.compile(r"\\begin\{(verbatim\*?|Verbatim|lstlisting|minted|comment|BVerbatim|alltt)\}")
    for line in text.split("\n"):
        if in_verb:
            out.append(line)
            if re.search(r"\\end\{" + re.escape(in_verb) + r"\}", line):
                in_verb = None
            continue
        m = begin_verb.search(line)
        j = 0
        n = len(line)
        cut = None
        while j < n:
            c = line[j]
            if m and j == m.start():
                break
            if c == "\\":
                if line.startswith("\\verb", j) and j + 5 < n and not line[j + 5].isalpha():
                    k = j + 5
                    if line[k] == "*":
                        k += 1
                    d = line[k] if k < n else ""
                    e = line.find(d, k + 1) if d else -1
                    j = e + 1 if e >= 0 else n
                    continue
                link = re.compile(r"\\(?:url|path|href)\s*\{").match(line, j)
                if link:                              # (an address's %20 starts no comment; BibTeX's % at a line's end does)
                    e = line.find("}", link.end())
                    if e < 0 and line.endswith("%"):
                        cut = n - 1
                        break
                    j = e + 1 if e >= 0 else n
                    continue
                j += 2
                continue
            if c == "%":
                cut = j
                break
            j += 1
        if m and (cut is None or cut > m.start()):
            if not re.search(r"\\end\{" + re.escape(m.group(1)) + r"\}", line[m.end():]):
                in_verb = m.group(1)
            out.append(line)
            continue
        out.append(line[:cut] + "\x01" if cut is not None else line)
    s = "\n".join(out)
    s = re.sub("\x01\n[ \t]*", "", s)
    return s.replace("\x01", "")


def for_tex(text):
    """TEXT as written for LaTeX to run, in a folder of its own. A file named from the paper's folder (./poppers.png)
    is found there only without its ./, as the paper's folder is searched and a path starting ./ is looked for nowhere
    else. A line too long for TeX (200000 characters: a plot's .pgf, its lines ended by %, joined as comments are
    taken out) is broken between commands, after a %."""
    text = re.sub(r"(\\(?:includegraphics|input|include|includepdf)\*?\s*(?:\[[^\]]*\])?\s*\{)\./", r"\1", text)
    def broken(line):
        if len(line) <= 50000:
            return line
        out, at = [], 0
        for m in re.finditer(r"(?<=\})(?=\\[A-Za-z])", line):      # (between "}" and a command: no space made)
            if m.start() - at >= 2000:
                out.append(line[at:m.start()] + "%")
                at = m.start()
        return "\n".join(out + [line[at:]])
    return "\n".join(broken(l) for l in text.split("\n"))


def drop_stray_braces(s):
    """The braces that never pair up, dropped: LaTeX lets a group run on to the end of the document (a stray "{" at a
    paragraph's start, say), but the converter reads groups whole. Verbatim-like environments and \\verb are left be."""
    skip = re.compile(r"\\begin\{(verbatim\*?|Verbatim|lstlisting|minted|comment|BVerbatim|alltt)\}.*?\\end\{\1\}"
                      r"|\\verb\*?([^A-Za-z\s*]).*?\2", re.S)
    open_, bad, j, n = [], [], 0, len(s)
    while j < n:
        c = s[j]
        if c == "\\":
            m = skip.match(s, j)
            j = m.end() if m else j + 2
            continue
        if c == "{":
            open_.append(j)
        elif c == "}":
            if open_:
                open_.pop()
            else:
                bad.append(j)
        j += 1
    bad = sorted(bad + open_)
    if not bad:
        return s
    return "".join(s[a + 1:b] for a, b in zip([-1] + bad, bad + [n]))


def png_size(data):
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return struct.unpack(">II", data[16:24])
    return None


def split_names(s):
    """A line of authors as its names: at the commas outside braces and math, and at "and" (the line's own braces
    round it all taken off)."""
    s = s.strip()
    while s.startswith("{"):
        g, e = read_group(s, 0)
        if g is None or s[e:].strip():
            break
        s = g.strip()
    out, depth, math, cur = [], 0, False, ""
    for ch in s:
        if ch == "$":
            math = not math
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
        if ch == "," and depth == 0 and not math:
            out.append(cur)
            cur = ""
        else:
            cur += ch
    out.append(cur)
    return [y for x in out for y in re.split(r"(?:^|\s+)and\s+|\\and(?![A-Za-z])", x.strip())]


# an abstract's heading set by hand: {\bf Abstract}, \textbf{Abstract.}, \section*{Abstract}
ABS_HEAD = r"(?:\{(?:\s*\\[A-Za-z]+)*\s*|\\(?:textbf|textsc|emph|section\*|subsection\*)\s*\{\s*)Abstract[.:]?\s*\}"


def marked_affil(m):
    """Whether the affiliations are shown with their marks: when the authors carry them too."""
    return bool(m.get("author_marks")) and bool(m.get("affil_marks"))


def tex_accents(tex):
    """Accents written in TeX (\\v{c}, \\'e, \\"{o}, \\~n, ...) as the letters they make (Mu\\~noz: Muñoz)."""
    def accent_m(m):
        base = m.group(3) or m.group(4) or ""
        return unicodedata.normalize("NFC", base[:1] + ACCENTS[m.group(1) or m.group(2)] + base[1:]) if base else ""
    sym = re.escape("".join(k for k in ACCENTS if not k.isalpha()))
    let = "".join(k for k in ACCENTS if k.isalpha())
    tex = re.sub(r"\\(?:([%s])|([%s])(?![A-Za-z]))\s*(?:\{([A-Za-z]?)\}|([A-Za-z]))" % (sym, let),
                 lambda m: accent_m(m), tex)
    return re.sub(r"\{([^{}\\]*)\}", r"\1", tex) if "\\" not in tex else tex    # ({\'e}: its braces)


def clean_mark(mk):
    """A mark as shown: \\rm, spaces and brackets dropped ($^{\\rm (a)}$ is a)."""
    return re.sub(r"\\[A-Za-z]+|[\s()]", "", mk)

EMAIL_LINE = re.compile(r"(?:e-?mails?\s*:?\s*)?[\w.+-]+@[\w.-]+(?:\s*[,;]?\s*(?:and\s+)?[\w.+-]+@[\w.-]+)*\.?", re.I)

def plain_text(tex):
    tex = tex_accents(tex)
    t = re.sub(r"\$([^$]*)\$", r"\1", tex)
    t = re.sub(r"\\(?:thanks|footnote)\s*\{[^{}]*\}", "", t)
    t = re.sub(r"\\\\", " ", t)
    t = re.sub(r"\\(?:[vh]space\*?|vskip|hskip|kern|raisebox|rule)\s*(?:\{[^{}]*\}|-?[\d.]+\s*(?:pt|cm|mm|em|ex|in|bp)?)", " ", t)
    t = re.sub(r"\\[A-Za-z]+\*?", " ", t)
    t = t.replace("{", "").replace("}", "").replace("~", " ")
    t = t.replace("``", "\u201c").replace("''", "\u201d").replace("---", "\u2014").replace("--", "\u2013")
    return re.sub(r"\s+", " ", t).strip()

def wrap_greek(page):
    """Polytonic Greek is missing from the reading fonts: put whole Greek words in span.greek (Noto Serif)."""
    if not re.search("[\u1f00-\u1fff]", page):
        return page

    def wrap(seg):
        return re.sub("(?<![\u0370-\u03ff\u1f00-\u1fff])([\u0370-\u03ff\u1f00-\u1fff]*[\u1f00-\u1fff][\u0370-\u03ff\u1f00-\u1fff]*)",
                      r'<span class="greek" lang="el">\1</span>', seg)
    parts = re.split(r"(<[^>]+>)", page)
    inside_greek = 0
    for k, part in enumerate(parts):
        if part.startswith("<"):
            if part.startswith('<span class="greek"'):
                inside_greek += 1
            elif part == "</span>" and inside_greek:
                inside_greek -= 1
        elif not inside_greek and re.search("[\u1f00-\u1fff]", part):
            parts[k] = wrap(part)
    return "".join(parts)



# --------------------------------------------------------------------------- converter
class Converter:
    def __init__(self, args):
        self.args = args
        self.src = Path(args.input).resolve()
        self.srcdir = self.src.parent
        self.warnings = {}
        self.macros = {}
        self.env_defs = {}
        self.thms = {}
        self.packages = set()
        self.graphicspath = []
        self.labels = {}
        self.label_anchor = {}
        self.bibcite = {}
        self.math_items = []
        self.pics = []                  # picture environments (TikZ, ...), drawn by LaTeX: {"src", "math"}
        self.setup = None               # the body's definitions and picture settings, in the order converted
        self._picmacros = None
        self.pending_fn = []
        self.fn_count = 0
        self.headings = []
        self.meta = {"title": None, "authors": [], "affil": [], "email": [], "date": None,
                     "thanks": [], "abstract": None, "keywords": None,
                     "author_marks": {}, "affil_marks": {}, "inst_keys": []}   # (marks: which affiliation is whose)
        self.title_done = False
        self.just_titled = False
        self.have_chapters = False
        self.image_cache = {}
        self.build = None
        self.expansions = 0
        self.boxes = {}                  # (\sbox's content, by the box's name)
        self.id_map = {}
        self.font_names = set()          # (fonts a plain TeX paper declares, \font\eightrm=...: nothing here)
        self.all_fn = []
        self.used_ids = {"l2m-top", "l2m-bar", "l2m-menu", "l2m-fnsheet", "refs-h", "abstract-h", "notes-h"}

    def sid(self, key):
        """A URL-safe, unique id for a LaTeX label (letters, digits, . _ ~ - only)."""
        key = key.strip()
        if key in self.id_map:
            return self.id_map[key]
        base = re.sub(r"[^A-Za-z0-9._~-]+", "-", key).strip("-") or "id"
        cand = base
        k = 2
        while cand in self.used_ids:
            cand = "%s-%d" % (base, k)
            k += 1
        self.id_map[key] = cand
        self.used_ids.add(cand)
        return cand

    def fresh_id(self, base):
        """An id not used yet, from BASE (a heading's title or number): another of the same name gets -2, -3, ..."""
        base = re.sub(r"[^A-Za-z0-9._~-]+", "-", base).strip("-") or "id"
        cand, k = base, 2
        while cand in self.used_ids:
            cand = "%s-%d" % (base, k)
            k += 1
        self.used_ids.add(cand)
        return cand

    # ------------------------------------------------------------------ messages
    def warn(self, msg):
        self.warnings[msg] = self.warnings.get(msg, 0) + 1

    def info(self, msg):
        if not self.args.quiet:
            print(msg, file=sys.stderr)

    # ------------------------------------------------------------------ source
    def find_file(self, name, basedir, exts):
        for base in [basedir, self.srcdir]:
            for ext in exts:
                p = (base / (name + ext)).resolve()
                if p.is_file():
                    return p
        return None

    def inline_inputs(self, text, basedir, depth=0):
        if depth > 20:
            return text

        def rep(m):
            name = (m.group(2) or m.group(3)).strip()
            p = self.find_file(name, basedir, [".tex", ""])
            if p is None or p.suffix not in (".tex", ".bbl", "", ".pgf", ".tikz"):   # (a figure's code too: .pgf, .tikz)
                if p is None:
                    self.warn("could not find \\%s{%s}" % (m.group(1), name))
                return m.group(0)
            sub = until_endinput(strip_comments(p.read_text(errors="replace")))
            return self.inline_inputs(sub, p.parent, depth + 1)

        def imp(m):                     # the import package: \import{dir}{file}, \subimport, \inputfrom, \includefrom
            d, name = m.group(2).strip(), m.group(3).strip()
            base = (basedir / d) if d else basedir
            p = self.find_file(name, base, [".tex", ""])
            if p is None or p.suffix not in (".tex", "", ".pgf", ".tikz"):
                if p is None:
                    self.warn("could not find \\%s{%s}{%s}" % (m.group(1), d, name))
                return m.group(0)
            sub = until_endinput(strip_comments(p.read_text(errors="replace")))
            return self.inline_inputs(sub, p.parent, depth + 1)

        text = re.sub(r"\\(subimport|import|inputfrom|includefrom|subinputfrom|subincludefrom)\*?\s*\{([^}]*)\}\s*\{([^}]*)\}", imp, text)
        return re.sub(r"\\(input|include)\s*(?:\{([^}]*)\}|(?<=\s)([^\s{}\\]+\.tex))", rep, text)

    # ------------------------------------------------------------------ definitions
    # "if the argument is empty" in a macro's body, \ifx#1\empty A\else B\fi (or \ifx\empty#1, \if\relax\detokenize{#1}
    # \relax): the one conditional a converter can decide, from the argument given; written as \l2mifempty{#1}{A}{B}
    # and decided as the macro is expanded (the macro is then expandable: \es{label}{formula} and the like)
    IFEMPTY = re.compile(r"\\ifx\s*(?:(#\d)\s*\\empty|\\empty\s*(#\d))(?![A-Za-z])|"
                         r"\\if\\relax\\detokenize\{(#\d)\}\\relax")

    def ifempty(self, body):
        """BODY with each "if #n is empty" conditional (IFEMPTY) written as \\l2mifempty{#n}{then}{else}."""
        out, i = [], 0
        while True:
            m = self.IFEMPTY.search(body, i)
            if not m:
                return "".join(out) + body[i:]
            arg = m.group(1) or m.group(2) or m.group(3)
            # its two branches, up to the matching \else and \fi (conditionals inside counted)
            depth, j, k, els, end = 0, m.end(), m.end(), None, None
            for t in re.finditer(r"\\(if[a-zA-Z]*|else|fi)(?![A-Za-z])", body[m.end():]):
                w = t.group(1)
                if w.startswith("if"):
                    depth += 1
                elif w == "else" and depth == 0 and els is None:
                    els = (m.end() + t.start(), m.end() + t.end())
                elif w == "fi":
                    if depth == 0:
                        end = (m.end() + t.start(), m.end() + t.end())
                        break
                    depth -= 1
            if end is None:
                return body
            yes = body[j:els[0]] if els else body[j:end[0]]
            no = body[els[1]:end[0]] if els else ""
            out.append(body[i:m.start()] + "\\l2mifempty{%s}{%s}{%s}" % (arg, yes, no))
            i = end[1]

    def parse_definition(self, s, m):
        """m matched a definition command at its start; register it and return the end index."""
        cmd, star = m.group(1), m.group(2)
        i = m.end()
        try:
            if cmd in ("newcommand", "renewcommand", "providecommand", "DeclareRobustCommand"):
                j = skip_ws(s, i)
                if s[j] == "{":
                    g, j = read_group(s, j)
                    name = g.strip()
                else:
                    mm = re.match(r"\\([A-Za-z@]+|.)", s[j:])
                    name = mm.group(0)
                    j += mm.end()
                name = name.lstrip("\\")
                nargs, default = 0, None
                o, j2 = read_opt(s, j)
                if o is not None:
                    nargs = int(o.strip() or 0)
                    j = j2
                    o, j2 = read_opt(s, j)
                    if o is not None:
                        default = o
                        j = j2
                body, j = read_group(s, j)
                if body is None:
                    return j
                if not (cmd == "providecommand" and name in self.macros):
                    self.macros[name] = dict(nargs=nargs, default=default, body=self.ifempty(body), math_only=False)
                return j
            if cmd == "DeclareMathOperator":
                g, j = read_group(s, i)
                if g is None:                                  # (\DeclareMathOperator\PSL{PSL}: the name unbraced)
                    mm = re.match(r"\s*(\\[A-Za-z@]+)", s[i:])
                    g, j = mm.group(1), i + mm.end()
                name = g.strip().lstrip("\\")
                body, j = read_group(s, j)
                op = "\\operatorname*" if star else "\\operatorname"
                self.macros[name] = dict(nargs=0, default=None, body="%s{%s}" % (op, body), math_only=True)
                return j
            if cmd in ("def", "gdef", "edef", "xdef"):
                mm = re.match(r"\s*\\([A-Za-z@]+|.)", s[i:])
                name = mm.group(1)
                j = i + mm.end()
                k = s.find("{", j)
                params = s[j:k]
                body, j = read_group(s, k)
                nargs = len(re.findall(r"#\d", params))
                self.macros[name] = dict(nargs=nargs, default=None, body=self.ifempty(body), math_only=False)
                delims = [x.strip() for x in re.split(r"#\d", params)]
                if nargs and any(delims):                      # (\def\be#1\ee{...}: what ends each argument)
                    self.macros[name]["delims"] = delims
                return j
            if cmd == "let":
                mm = re.match(r"\s*\\([A-Za-z@]+)\s*=?\s*(\\[A-Za-z@]+|.)", s[i:])
                if mm:
                    name, src = mm.group(1), self.macros.get(mm.group(2)[1:])
                    if name in self.macros and src and not src["nargs"] and src["body"].strip() == "\\" + name:
                        # LaTeX's own command put back from its copy (\let\ring\r \def\r{...} ... \let\r\ring): the
                        # paper's no more in running text; the formulas before it keep the paper's
                        self.macros[name] = dict(self.macros[name], math_only=True)
                    else:
                        self.macros[name] = dict(nargs=0, default=None, body=mm.group(2), math_only=False)
                    return i + mm.end()
                return i
            if cmd in ("newenvironment", "renewenvironment"):
                name, j = read_group(s, i)
                nargs, default = 0, None
                o, j2 = read_opt(s, j)
                if o is not None:
                    nargs = int(o.strip() or 0)
                    j = j2
                    o, j2 = read_opt(s, j)
                    if o is not None:
                        default = o
                        j = j2
                begin, j = read_group(s, j)
                end, j = read_group(s, j)
                self.env_defs[name.strip()] = dict(nargs=nargs, default=default, begin=begin, end=end)
                return j
            if cmd == "theoremstyle":
                g, j = read_group(s, i)
                self.thm_style = g.strip()
                return j
            if cmd == "newtheorem":
                name, j = read_group(s, i)
                shared, j2 = read_opt(s, j)
                j = j2
                title, j = read_group(s, j)
                _, j = read_opt(s, j)
                self.thms[name.strip()] = dict(title=title, style=getattr(self, "thm_style", "plain"),
                                               numbered=not star)
                return j
            if cmd == "declaretheorem":
                o, j = read_opt(s, i)
                name, j = read_group(s, j)
                opts = dict(re.findall(r"(\w+)\s*=\s*([^,\]]+)", o or ""))
                title = opts.get("name", opts.get("title", name.strip().capitalize()))
                self.thms[name.strip()] = dict(title=title.strip(), style=opts.get("style", "plain").strip(),
                                               numbered="numbered" not in opts or opts["numbered"] != "no")
                return j
        except (ParseError, AttributeError, ValueError, IndexError):
            self.warn("could not parse a \\%s definition" % cmd)
        return i

    DEF_RE = re.compile(r"\\(newcommand|renewcommand|providecommand|DeclareRobustCommand|DeclareMathOperator|"
                        r"def|gdef|edef|xdef|let|newenvironment|renewenvironment|theoremstyle|newtheorem|"
                        r"declaretheorem)(\*?)(?![A-Za-z])")

    def scan_definitions(self, s):
        i = 0
        while True:
            m = self.DEF_RE.search(s, i)
            if not m:
                break
            i = max(self.parse_definition(s, m), m.end())
        self.unroll_alphabets(s)

    # macros made in a loop over a list, a style file's alphabets: \clist_map_inline:nn{A,B,...}{
    # \expandafter\def\csname c#1\endcsname{\mathcal{#1}} ...} (and \@for, \foreach), \cA to \cZ each \mathcal{A}...
    LOOP_RE = re.compile(r"\\(?:clist_map_inline:nn|foreach\s*\\(\w+)\s*in|@for\s*\\(\w+)\s*:=)\s*")
    CSDEF_RE = re.compile(r"\\expandafter\s*\\[gex]?def\s*\\csname\s*([^\\{}]*?)(#1|\\(\w+))([^\\{}]*?)\s*\\endcsname\s*")

    def unroll_alphabets(self, s):
        for m in self.LOOP_RE.finditer(s):
            var = m.group(1) or m.group(2)
            j = m.end()
            if s[j:j + 1] == "{":
                items, j = read_group(s, j)
            else:                                              # (\@for\x:=a,b,c\do{...})
                k = s.find("\\do", j)
                if k < 0:
                    continue
                items, j = s[j:k], k + 3
            body, j = read_group(s, j)
            if items is None or body is None:
                continue
            names = [x.strip() for x in items.split(",") if x.strip()]
            if not names or not all(re.fullmatch(r"[A-Za-z0-9]+", x) for x in names):
                continue
            for d in self.CSDEF_RE.finditer(body):
                if d.group(3) and d.group(3) != var:
                    continue
                mac, k = read_group(body, d.end())
                if mac is None:
                    continue
                param = "#1" if not var else "\\" + var
                for x in names:
                    name = d.group(1) + x + d.group(4)
                    if re.fullmatch(r"[A-Za-z]+", name) and name not in self.macros:
                        self.macros[name] = dict(nargs=0, default=None, body=mac.replace(param, x), math_only=False)

    def parse_preamble(self, pre):
        self.scan_definitions(pre)
        self.font_names |= set(re.findall(r"\\font\s*\\([A-Za-z]+)", pre))   # (\font\ticp=cmcsc10: \ticp then nothing)
        for m in re.finditer(r"\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}", pre):
            for p in m.group(1).split(","):
                p = p.strip()
                self.packages.add(p)
                local = self.srcdir / (p + ".sty")
                if local.is_file() and p not in getattr(self, "_seen_sty", set()):
                    self._seen_sty = getattr(self, "_seen_sty", set()) | {p}
                    before = set(self.macros)
                    self.scan_definitions(strip_comments(local.read_text(errors="replace")))
                    for k in set(self.macros) - before:
                        self.macros[k]["from_sty"] = True
        m = re.search(r"\\graphicspath\s*\{", pre)
        if m:
            g, _ = read_group(pre, m.end() - 1)
            self.graphicspath = re.findall(r"\{([^}]*)\}", g)
        self.have_chapters = bool(re.search(r"\\documentclass\s*(?:\[[^\]]*\])?\s*\{(book|report|memoir|scrbook|scrreprt)\}", pre))
        self.grab_meta(pre)

    META_RE = re.compile(r"\\(title|authors?|date|affiliation|affil|address|institute|institution|emailAdd|email|thanks|"
                         r"keywords|abstract|preprint)(?![A-Za-z])")

    def grab_meta(self, s):
        i = 0
        while True:
            m = self.META_RE.search(s, i)
            if not m:
                return
            i = self.meta_command(s, m.group(1), m.end())

    NOTE_GROUP = re.compile(r"\\(?:footnote|note|thanks|email|emailAdd)\*?(?![A-Za-z])\s*(?:\[[^\]]*\])?\s*\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}")

    def meta_command(self, s, name, i):
        o, j = read_opt(s, i)
        g, j = read_group(s, j)
        if g is None:
            return i
        if name == "title":
            self.meta["title"] = g
        elif name == "author":
            g = re.sub(r"\\note(?![A-Za-z])", r"\\footnote", g)     # (jheppub's \note: a footnote to the name)
            nm = re.search(r",\s*(" + self.NOTE_GROUP.pattern + r")\s*$", g)      # ("Name,\note{...}", jheppub's way: the
            if nm:                                                             # comma is the list's, not the note's)
                g = g[:nm.start()] + nm.group(1)
            # jheppub, authblk, elsarticle: \author[a,b]{Name,} ... \affiliation[a]{...}, the marks to the affiliations (the
            # comma or "and" written with the name, jheppub's way: the commas are put back between the names)
            parts = [re.sub(r",\s*$", "", p.strip()) for p in re.split(r"\\and(?![A-Za-z])", g)]
            parts = [p for p in parts if p]
            # (the marks alone: an ORCID link written among them, \orcidlink{...}, is none)
            o = ",".join(x for x in re.sub(r"\s+", "", o or "").split(",") if x and "\\" not in x)
            if o and len(parts) == 1:
                self.meta["author_marks"][len(self.meta["authors"])] = o
            self.meta["authors"].extend(parts)
        elif name == "authors":
            # putex.sty and the like: "A,\worksat{\X} B,\worksat{\X} and C \worksat{\Y}", the marks to the institutions
            keys = self.meta["inst_keys"]
            for chunk in re.split(r"(\\worksat\s*\{(?:[^{}]|\{[^{}]*\})*\})", g):
                w = re.match(r"\\worksat\s*\{(.*)\}$", chunk, re.S)
                if w:                                  # the institutions of the author just named, as their numbers
                    nums = [str(keys.index(k) + 1) for k in re.findall(r"\\([A-Za-z]+)", w.group(1)) if k in keys]
                    if nums and self.meta["authors"]:
                        self.meta["author_marks"][len(self.meta["authors"]) - 1] = ",".join(nums)
                    continue
                # (split at the commas between names, not in a note to one: "A\footnote{e-mail: a}, B" is two names)
                notes = []
                chunk = self.NOTE_GROUP.sub(lambda n: notes.append(n.group(0)) or "\x02%d\x02" % (len(notes) - 1), chunk)
                for p in re.split(r",|\s+and\s+|\\and(?![A-Za-z])", chunk):
                    p = re.sub(r"\x02(\d+)\x02", lambda n: notes[int(n.group(1))], p).strip()
                    if not p:
                        continue
                    if p.startswith(("\\footnote", "\\thanks")) and self.meta["authors"]:   # (a note after the comma: the name's before)
                        self.meta["authors"][-1] += p
                    else:
                        self.meta["authors"].append(p)
        elif name == "institution":                  # putex.sty: \institution{Key}{Name, place}
            g2, j2 = read_group(s, j)
            if g2 is not None:
                self.meta["inst_keys"].append(g.strip())
                self.meta["affil_marks"][len(self.meta["affil"])] = str(len(self.meta["inst_keys"]))
                self.meta["affil"].append(g2)
                j = j2
        elif name == "preprint":
            pass
        elif name == "date":
            self.meta["date"] = g
        elif name in ("affiliation", "affil", "address", "institute"):
            if o and o.strip():
                self.meta["affil_marks"][len(self.meta["affil"])] = o.strip()
            self.meta["affil"].append(g)
        elif name in ("emailAdd", "email"):
            self.meta["email"].append(g)
        elif name == "thanks":
            self.meta["thanks"].append(g)
        elif name == "keywords":
            self.meta["keywords"] = g
        elif name == "abstract":
            self.meta["abstract"] = g
        return j

    # ------------------------------------------------------------------ theorems
    def thm_info(self, env):
        if env in self.thms:
            return self.thms[env]
        base = env.rstrip("*")
        if base in DEFAULT_THMS and env not in self.env_defs:
            title, style = DEFAULT_THMS[base]
            return dict(title=title, style=style, numbered=not env.endswith("*"))
        return None

    def outside_definitions(self, body, change):
        """BODY with CHANGE made to it, but for the definitions in it (\\newcommand{\\be}{\\begin{equation}} there is no use of \\be)."""
        kept = dict(self.macros), dict(self.env_defs), dict(self.thms), dict(self.warnings)
        out, i = [], 0
        for m in self.DEF_RE.finditer(body):
            if m.start() >= i:
                k = max(self.parse_definition(body, m), m.end())
                out += [change(body[i:m.start()]), body[m.start():k]]
                i = k
        self.macros, self.env_defs, self.thms, self.warnings = kept
        return "".join(out) + change(body[i:])

    def expand_env_shortcuts(self, body):
        """Expand argument-free macros such as \\be -> \\begin{equation}, so environments are visible."""
        short = {k: d["body"] for k, d in self.macros.items() if d["nargs"] == 0 and self.expandable(k, sty=True) and
                 k not in self.picture_macros() and re.search(r"\\(begin|end)\s*\{", d["body"])}
        if short:
            pat = re.compile(r"\\(%s)(?![A-Za-z@])" % "|".join(sorted(map(re.escape, short), key=len, reverse=True)))
            for _ in range(5):
                new = self.outside_definitions(body, lambda part: pat.sub(lambda m: short[m.group(1)], part))
                if new == body:
                    break
                body = new
        return self.outside_definitions(body, self.expand_display_shortcuts)

    DISPLAY_BEGIN = re.compile(r"\\begin\s*\{(equation|align|gather|multline|eqnarray|flalign|alignat)\*?\}")

    EMPHEQ = re.compile(r"\\begin\s*\{empheq\}\s*(?:\[[^\]]*(?:\[[^\]]*\][^\]]*)*\]\s*)?\{([a-z]+\*?)(?:=\d+)?\}")

    def open_empheq(self, body):
        """\\begin{empheq}[box=\\fbox]{align} ... \\end{empheq}: the align it draws, without the box."""
        out, i = [], 0
        for m in self.EMPHEQ.finditer(body):
            e = re.compile(r"\\end\s*\{empheq\}").search(body, m.end())
            if m.start() < i or not e:
                continue
            out.append(body[i:m.start()] + "\\begin{%s}%s\\end{%s}" % (m.group(1), body[m.end():e.start()], m.group(1)))
            i = e.end()
        return "".join(out) + body[i:]

    def expand_display_shortcuts(self, body):
        """Expand what writes a displayed formula through a definition of the paper's, so that it is one as an
        equation environment is (a block of its own, numbered, labelled): a macro with arguments, \\es{label}{formula},
        and an environment of the paper's own, \\begin{calign} ... \\end{calign}, whose code holds equation and the like.
        A heading made by a macro too (\\newcommand{\\sectiono}[1]{\\section{#1}\\setcounter{equation}{0}})."""
        envs = {k: d for k, d in self.env_defs.items() if not d["nargs"] and self.DISPLAY_BEGIN.search(d["begin"] or "")}
        for k, d in envs.items():
            body = re.sub(r"\\begin\s*\{%s\}" % re.escape(k), lambda m: d["begin"], body)
            body = re.sub(r"\\end\s*\{%s\}" % re.escape(k), lambda m: d["end"] or "", body)
        macs = [k for k, d in self.macros.items() if d["nargs"] and self.expandable(k, sty=True) and k not in self.picture_macros()
                and re.fullmatch(r"[A-Za-z]+", k) and (d.get("delims") or self.DISPLAY_BEGIN.search(d["body"]) or self.BLOCK_CMD.search(d["body"]))]
        if not macs:
            return body
        pat = re.compile(r"\\(%s)(?![A-Za-z@])" % "|".join(sorted(map(re.escape, macs), key=len, reverse=True)))
        out, i = [], 0
        for m in pat.finditer(body):
            if m.start() < i:
                continue
            try:
                text, j = self.expand_macro(m.group(1), body, m.end())
            except ParseError:
                continue
            out.append(body[i:m.start()] + text)
            i = j
        return "".join(out) + body[i:]

    NATIVE = {"section", "subsection", "subsubsection", "paragraph", "subparagraph", "chapter", "part",
              "maketitle", "title", "author", "date", "caption", "label", "ref", "eqref", "cite", "footnote",
              "item", "emph", "textbf", "textit", "texttt", "begin", "end", "bibliography", "appendix", "thanks",
              "url", "href", "includegraphics", "abstract", "keywords", "affiliation", "email", "emailAdd",
              "tableofcontents", "printbibliography", "bibitem", "proof", "qed", "par", "footnotemark",
              "footnotetext", "newline", "and", "today", "verb", "input", "include"}
    NATIVE_ENVS = {"thebibliography", "itemize", "enumerate", "description", "equation", "equation*", "align",
                   "align*", "gather", "gather*", "multline", "multline*", "eqnarray", "eqnarray*", "figure",
                   "figure*", "table", "table*", "tabular", "abstract", "center", "quote", "quotation", "verbatim"}
    COMPLEX = re.compile(r"@|\\(if[a-z]*|else|fi|expandafter|csname|endcsname|futurelet|edef|xdef|def|gdef|let|"
                         r"relax|protect|noexpand|the|advance|global|long|makeatletter|makeatother|setlength|"
                         r"renewcommand|newcommand|begingroup|endgroup|ifx|ifdim|ifnum)(?![A-Za-z])")

    def expandable(self, name, sty=False):
        """Whether a user macro may be expanded in running text (not LaTeX internals or our own commands).
        sty: also one defined in a style file sent with the paper."""
        d = self.macros.get(name)
        if not d or d["math_only"] or (d.get("from_sty") and not sty) or name in self.NATIVE:
            return False
        # (a \relax in it, a plain TeX habit, \def\II{\relax{I\kern-.1em I}}, is nothing to fear)
        return not self.COMPLEX.search(re.sub(r"\\relax(?![A-Za-z])", "", d["body"]))

    def _alias_re(self, builtin):
        names = [k for k, d in self.macros.items()
                 if d["nargs"] <= 1 and re.search(r"\\(%s)(?![A-Za-z])" % builtin, d["body"])]
        alt = "|".join([builtin] + [re.escape(n) for n in sorted(names, key=len, reverse=True)])
        return re.compile(r"\\(?:%s)(?![A-Za-z@])" % alt)

    def nonum_re(self):
        if not hasattr(self, "_nonum"):
            self._nonum = self._alias_re("nonumber|notag")
        return self._nonum

    def label_re(self):
        if not hasattr(self, "_labre"):
            self._labre = self._alias_re("label")
        return self._labre

    # ------------------------------------------------------------------ auto labels
    def add_auto_labels(self, body):
        out = []
        i = 0
        n = len(body)
        count = [0]

        def new():
            count[0] += 1
            return "\\label{%s%d}" % (AUTO, count[0])

        while i < n:
            c = body[i]
            if c != "\\":
                out.append(c)
                i += 1
                continue
            if body.startswith("\\verb", i) and i + 5 < n and not body[i + 5].isalpha():
                k = i + 5 + (1 if body[i + 5] == "*" else 0)
                e = body.find(body[k], k + 1)
                e = n if e < 0 else e + 1
                out.append(body[i:e])
                i = e
                continue
            m = BEGIN_RE.match(body, i)
            if m:
                env = m.group(1)
                j = m.end()
                if find_env_end(body, env, j) is None and (env in VERB_ENVS or env in ("equation", "multline") or env in ROW_MATH):
                    out.append(body[i:j])                  # (never closed: warned of when it is converted)
                    i = j
                    continue
                if env in VERB_ENVS:
                    _, after = env_end(body, j, env)
                    out.append(body[i:after])
                    i = after
                    continue
                info = self.thm_info(env)
                if info and info["numbered"]:
                    _, j2 = read_opt(body, j)
                    out.append(body[i:j2] + new())
                    i = j2
                    continue
                if env in ("equation", "multline"):
                    end, after = env_end(body, j, env)
                    inner = body[j:end]
                    skip = self.nonum_re().search(inner) or self.label_re().search(inner)
                    lab = "" if skip else new()
                    out.append(body[i:j] + inner + lab + body[end:after])
                    i = after
                    continue
                if env in ROW_MATH:
                    k = j
                    if env in ("alignat", "xalignat", "xxalignat"):
                        _, k = read_group(body, k)
                    end, after = env_end(body, j, env)
                    rows = []
                    carried = False   # amsmath: a label in an unnumbered row moves to the next numbered row
                    for row, sep in split_top_keep(body[k:end], ROW_SEP):
                        has_label = bool(self.label_re().search(row))
                        if self.nonum_re().search(row) or not row.strip():
                            carried = carried or has_label
                        else:
                            if not (has_label or carried):
                                row += new()
                            carried = False
                        rows.append(row + sep)
                    out.append(body[i:k] + "".join(rows) + body[end:after])
                    i = after
                    continue
                out.append(body[i:j])
                i = j
                continue
            m = SECT_RE.match(body, i)
            if m:
                j = m.end()
                _, j = read_opt(body, j)
                g, j2 = read_group(body, j)
                if g is not None:
                    out.append(body[i:j2] + ("" if m.group(2) else new()))
                    i = j2
                    continue
            m = CAPTION_RE.match(body, i)
            if m:
                j = m.end()
                _, j = read_opt(body, j)
                g, j2 = read_group(body, j)
                if g is not None:
                    out.append(body[i:j2] + new())
                    i = j2
                    continue
            out.append(body[i:i + 2])
            i += 2
        return "".join(out)

    # ------------------------------------------------------------------ LaTeX run
    def tex_env(self):
        """Where LaTeX and BibTeX look: the paper's folder first, then TeX Live, then Epsilon's own tex/ (styles papers
        often load without shipping, which TeX Live lacks: JHEP's)."""
        env = os.environ.copy()
        for var in ("TEXINPUTS", "BIBINPUTS", "BSTINPUTS"):
            env[var] = str(self.srcdir) + os.pathsep + env.get(var, "") + os.pathsep + str(HERE / "tex")
        return env

    def compile(self, text, stem):
        tex = self.build / (stem + ".tex")
        tex.write_text(for_tex(text))
        env = self.tex_env()
        engine = self.args.engine

        def run(cmd):
            try:
                return subprocess.run(cmd, cwd=self.build, env=env, stdout=subprocess.PIPE,
                                      stderr=subprocess.STDOUT, text=True, errors="replace", timeout=600)
            except FileNotFoundError:
                sys.exit("epsilon_convert: %s not found; is TeX installed and on PATH?" % cmd[0])

        # no PDF written (only the labels file is read): the run neither reads the figures nor writes the pages
        latex = [engine, "-no-pdf" if engine == "xelatex" else "-draftmode", "-interaction=nonstopmode", "-file-line-error",
                 stem + ".tex"]
        shipped = self.srcdir / (self.src.stem + ".bbl")
        if not shipped.exists():
            found = list(self.srcdir.glob("*.bbl"))
            shipped = found[0] if len(found) == 1 else None
        if shipped:
            shutil.copy(shipped, self.build / (stem + ".bbl"))
        # LaTeX runs once: the labels file it writes already holds the final numbers (they are read from it, not
        # from the PDF); a second run only when bibtex or biber made the bibliography, for its citation labels
        self.info("running %s ..." % engine)
        r = run(latex)
        for _ in range(6):                       # a package missing from this TeX Live: fetched, and again
            if not self.fetch_missing(r.stdout):
                break
            r = run(latex)
        aux = self.build / (stem + ".aux")
        auxtext = aux.read_text(errors="replace") if aux.exists() else ""
        m = re.search(r"\\bibdata\{([^}]*)\}", auxtext)
        rebuilt = False
        if m:
            bibs = [b.strip() for b in m.group(1).split(",") if b.strip()]
            have = all((self.srcdir / (b if b.endswith(".bib") else b + ".bib")).exists() for b in bibs)
            if have or not shipped:
                self.info("running bibtex ...")
                b = run(["bibtex", stem])
                if self.fetch_missing(b.stdout):
                    run(["bibtex", stem])
                rebuilt = True
        elif (self.build / (stem + ".bcf")).exists() and not shipped and shutil.which("biber"):
            self.info("running biber ...")
            run(["biber", "--input-directory", str(self.srcdir), stem])
            rebuilt = True
        if rebuilt:
            r = run(latex)
        if not aux.exists():
            tail = "\n".join(r.stdout.splitlines()[-25:])
            # (a file LaTeX could not find, named first: the end of the log shows only the line after it)
            gone = re.findall(r"File `([^']+)' not found", r.stdout)
            why = ("a file is missing: %s (in neither the paper's sources nor this TeX Live). " % ", ".join(dict.fromkeys(gone))) if gone else ""
            sys.exit("epsilon_convert: LaTeX produced no .aux file; " + why + "End of the log:\n" + tail)
        if r.returncode != 0:
            errs = [l for l in r.stdout.splitlines() if re.match(r"^.*:\d+: ", l)]
            self.warn("LaTeX reported errors (the page may still be fine): " + (errs[0] if errs else "see log"))
        bbl = self.build / (stem + ".bbl")
        # (revtex's footnotes come back through BibTeX with the accents LaTeX's own way: \protect \mathaccentV {bar}016
        # is \bar)
        bib = re.sub(r"\\protect\s*\\mathaccentV\s*\{([A-Za-z]+)\}\s*[0-9A-Fa-f]{3}\s*", r"\\\1",
                     bbl.read_text(errors="replace")) if bbl.exists() else ""
        return aux.read_text(errors="replace"), bib

    def fetch_missing(self, log):
        """On a machine that allows it (EPSILON_TLMGR set: the path of a file listing what was added), the TeX Live
        packages holding the files LaTeX could not find (styles, classes, bibliography styles, fonts) are installed.
        True if something was."""
        want = os.environ.get("EPSILON_TLMGR")
        if not want or not shutil.which("tlmgr") or not log:
            return False
        names = set(re.findall(r"File `([^'\s]+\.(?:sty|cls|clo|def|fd|cfg|tex|bst|bbx|cbx|lbx))' not found", log))
        names |= set(re.findall(r"I couldn't open style file ([^\s]+\.bst)", log))
        names |= {n + ".tfm" for n in re.findall(r"Font \\[^=]+=([A-Za-z0-9_-]+)(?:[^\n]*?)not loadable: Metric \(TFM\) file", log)}
        names |= {n + ".tfm" for n in re.findall(r"mktextfm ([A-Za-z0-9_-]+)", log)}
        tried = self.__dict__.setdefault("tl_tried", set())
        added = []
        for n in sorted(names - tried):
            tried.add(n)
            try:
                r = subprocess.run(["tlmgr", "search", "--global", "--file", "/" + n], capture_output=True, text=True, timeout=180)
            except (OSError, subprocess.SubprocessError):
                continue
            pkg = None
            for m in re.finditer(r"^([^\s:][^:\n]*):\n((?:\t[^\n]*\n?)+)", r.stdout, re.M):
                if any(line.strip().endswith("/" + n) for line in m.group(2).splitlines()):
                    pkg = m.group(1).strip()
                    break
            if not pkg:
                continue
            self.info("installing %s (for %s) ..." % (pkg, n))
            i = subprocess.run(["tlmgr", "install", pkg], capture_output=True, text=True, timeout=600)
            if i.returncode == 0:
                added.append(pkg)
        if added:
            try:
                with open(want, "a") as f:
                    f.write("\n".join(added) + "\n")
            except OSError:
                pass
        return bool(added)

    def parse_aux(self, aux):
        for m in re.finditer(r"\\newlabel\{", aux):
            try:
                key, j = read_group(aux, m.end() - 1)
                val, j = read_group(aux, j)
                fields = []
                k = 0
                while True:
                    g, k2 = read_group(val, k)
                    if g is None:
                        break
                    fields.append(g)
                    k = k2
            except ParseError:
                continue
            if key.endswith("@cref") or not fields:
                continue
            self.labels[key] = fields[0]
            if len(fields) >= 4:
                self.label_anchor[key] = fields[3]
        for m in re.finditer(r"\\bibcite\{", aux):
            try:
                key, j = read_group(aux, m.end() - 1)
                val, j = read_group(aux, j)
            except ParseError:
                continue
            if val.startswith("{"):
                fields = []
                k = 0
                while True:
                    g, k2 = read_group(val, k)
                    if g is None:
                        break
                    fields.append(g)
                    k = k2
                if len(fields) >= 3 and fields[2].strip("{} \t\n"):
                    self.bibcite[key] = dict(num=fields[0], year=fields[1], short=fields[2],
                                             long=fields[3] if len(fields) > 3 else fields[2])
                    continue
                if fields:
                    self.bibcite[key] = dict(num=fields[0])
                    continue
            self.bibcite[key] = dict(num=val)

    # ------------------------------------------------------------------ numbers and refs
    def number(self, key):
        v = self.labels.get(key)
        if v is None:
            return None
        v = re.sub(r"\\(relax|ignorespaces|protect)(?![A-Za-z])", "", v).strip()
        return v

    def number_html(self, key):
        v = self.number(key)
        return "??" if v is None else self.convert_inline(v).strip()

    def ref_html(self, key, kind="ref"):
        key = key.strip()
        if key not in self.labels:
            self.warn("undefined reference %s" % key)
            return "??"
        num = self.number_html(key)
        if kind == "eqref":
            num = "(%s)" % num
        elif kind in ("autoref", "cref", "Cref"):
            anchor = self.label_anchor.get(key, "")
            base = anchor.split(".")[0]
            names = REF_KINDS.get(base)
            if base.startswith("theorem") or base in self.thms:
                names = (self.thms.get(base, {}).get("title", "Theorem"),) * 2
            if names:
                word = names[0] if kind in ("autoref", "Cref") else names[1]
                if base == "equation":
                    num = "(%s)" % num
                return '%s\u00a0<a href="#%s">%s</a>' % (word, self.sid(key), num)
        return '<a href="#%s">%s</a>' % (self.sid(key), num)

    def cite_html(self, cmd, opts, keys):
        items = []
        natbib = False
        for k in keys:
            k = k.strip()
            if not k:
                continue
            bc = self.bibcite.get(k)
            if bc is None:
                self.warn("undefined citation %s" % k)
                items.append(("?", "?", "?", k))
                continue
            if "short" in bc:
                natbib = True
                items.append((self.convert_inline(bc["num"]), self.convert_inline(bc["short"]),
                              self.convert_inline(bc["year"]), k))
            else:
                items.append((self.convert_inline(bc["num"]), None, None, k))
        pre = post = ""
        if len(opts) == 1 and opts[0]:
            post = self.convert_inline(opts[0])
        elif len(opts) >= 2:
            pre = self.convert_inline(opts[0]) if opts[0] else ""
            post = self.convert_inline(opts[1]) if opts[1] else ""

        def link(k, text):
            return '<a href="#%s">%s</a>' % (self.sid("cite:" + k), text)

        if natbib:
            if cmd in ("citeauthor", "citeauthor*"):
                return ", ".join(link(k, a) for _, a, _, k in items)
            if cmd in ("citeyear", "citeyearpar"):
                return ", ".join(link(k, y) for _, _, y, k in items)
            if cmd in ("citep", "citep*", "parencite", "autocite", "citealp"):
                inner = "; ".join(link(k, "%s, %s" % (a, y)) for _, a, y, k in items)
                inner = (pre + " " if pre else "") + inner + (", " + post if post else "")
                return inner if cmd == "citealp" else "(%s)" % inner
            return "; ".join("%s (%s)" % (a, link(k, y)) for _, a, y, k in items) + (" (%s)" % post if post else "")
        inner = ", ".join(link(k, n) for n, _, _, k in items)
        if post:
            inner += ", " + post
        if pre:
            inner = pre + " " + inner
        return '<span class="cite">[%s]</span>' % inner

    # ------------------------------------------------------------------ math
    def math(self, tex, display):
        tex = re.sub(r"\\label\s*\{[^}]*\}", "", tex)
        tex = self.take_pictures(tex, True)
        tex = re.sub(r"\\eqref\s*\{([^}]*)\}", lambda m: "\\text{(%s)}" % (self.number(m.group(1)) or "??"), tex)
        tex = re.sub(r"\\ref\s*\{([^}]*)\}", lambda m: "\\text{%s}" % (self.number(m.group(1)) or "??"), tex)
        tex = tex.strip()
        self.math_items.append({"tex": tex, "display": display})
        return "\x00M%d\x00" % (len(self.math_items) - 1)

    def mathjax_config(self):
        macros = {}
        # a command redefined through a copy of itself, \let\originalleft\left \renewcommand{\left}{...\originalleft}
        # (spacing tricks for LaTeX's own commands): for MathJax a loop (the copy is the new command), so both are
        # left out and MathJax's own command stays
        copies = {k: d["body"].strip()[1:] for k, d in self.macros.items()
                  if re.fullmatch(r"\\[A-Za-z]+", d["body"].strip()) and d["nargs"] == 0}
        looped = set()
        for k, target in copies.items():
            d = self.macros.get(target)
            if d and re.search(r"\\%s(?![A-Za-z])" % re.escape(k), d["body"]):
                looped |= {k, target}
        for name, d in self.macros.items():
            if name in looped or d.get("delims"):
                continue
            if not (re.fullmatch(r"[A-Za-z]+", name) or re.fullmatch(r"[^A-Za-z\s{}\\%#$&^_~]", name)):
                continue
            if name in self.NATIVE or name in self.picture_macros() or "@" in d["body"] or re.search(r"\\(csname|expandafter|futurelet|ifx|ifdim|ifnum)", d["body"]):
                continue
            if d["nargs"] == 0:
                macros[name] = d["body"]
            elif d["default"] is None:
                macros[name] = [d["body"], d["nargs"]]
            else:
                macros[name] = [d["body"], d["nargs"], d["default"]]
        extras = {"ensuremath": ["#1", 1], "xspace": "", "qedhere": "", "bm": ["\\boldsymbol{#1}", 1],
                  "nobreak": "", "allowbreak": "", "mathbbm": ["\\mathbb{#1}", 1],
                  "intertext": ["\\text{#1}", 1], "shortintertext": ["\\text{#1}", 1],
                  "num": ["#1", 1], "si": ["\\mathrm{#1}", 1], "SI": ["#1\\,\\mathrm{#2}", 2],
                  "textsc": ["\\text{#1}", 1], "vspace": ["", 1], "nolimits": "", "displaybreak": "",
                  "dd": "\\mathrm{d}", "mathds": ["\\mathbb{#1}", 1], "boldmath": "", "unboldmath": "",
                  "slashed": ["{\\not{#1}}", 1], "dag": "\\dagger", "Bar": ["\\bar{#1}", 1],
                  "Tilde": ["\\tilde{#1}", 1], "Hat": ["\\hat{#1}", 1], "Tr": "\\operatorname{Tr}",
                  "tr": "\\operatorname{tr}", "widecheck": ["\\check{#1}", 1], "tcboxmath": ["\\boxed{#1}", 1],
                  "footnote": ["", 1], "footnotesize": "", "small": "", "toprule": "\\hline", "midrule": "\\hline",
                  "bottomrule": "\\hline", "href": ["#2", 2], "relax": "", "ensuremath": ["#1", 1],
                  "bbone": "\\mathbb{1}", "one": "\\mathbb{1}", "tikzsetnextfilename": ["", 1], "litfont": "", "nicefrac": ["{}^{#1}\\!/\\!{}_{#2}", 2],
                  "raisebox": ["\\raise{#1}{#2}", 2]}
        for k, v in extras.items():
            macros.setdefault(k, v)
        pk = ["base", "ams", "newcommand", "configmacros", "textmacros", "boldsymbol", "upgreek", "noundefined"]
        optional = {"mathtools": "mathtools", "physics": "physics", "braket": "braket", "cancel": "cancel",
                    "xcolor": "color", "color": "color", "mhchem": "mhchem", "gensymb": "gensymb",
                    "cases": "cases", "empheq": "empheq", "centernot": "centernot", "extpfeil": "extpfeil"}
        for p, mjp in optional.items():
            if p in self.packages and mjp not in pk:
                pk.append(mjp)
        return macros, pk

    # ------------------------------------------------------------------ inline conversion
    def expand_macro(self, name, s, i):
        d = self.macros[name]
        args = []
        k = i
        if d.get("delims"):
            args, k = read_delimited(s, i, d["delims"])
            if args is None:
                self.warn("\\%s without what ends it (%s)" % (name, " ".join(x for x in d["delims"] if x)))
                return "", i
        elif d["nargs"] > 0:
            if d["default"] is not None:
                o, k2 = read_opt(s, k)
                if o is None:
                    args.append(d["default"])
                else:
                    args.append(o)
                    k = k2
            while len(args) < d["nargs"]:
                a, k = read_arg(s, k)
                args.append(a if a is not None else "")
        body = d["body"]
        for n in range(len(args), 0, -1):
            body = body.replace("#%d" % n, args[n - 1])
        if re.search(r"\\[A-Za-z]+$", body) and re.match(r"[A-Za-z]", s[k:k + 1]):
            body += " "                      # (\def\br{\hfill\break} before "G.": a command, then G, not \breakG)
        while "\\l2mifempty{" in body:                     # (decided now, the argument known)
            at = body.index("\\l2mifempty{")
            a, j = read_group(body, at + 11)
            yes, j = read_group(body, j)
            no, j = read_group(body, j)
            if a is None or yes is None or no is None:
                break
            body = body[:at] + (yes if not a.strip() else no) + body[j:]
        self.expansions += 1
        if self.expansions > 200000:
            raise ParseError("macro expansion does not terminate (\\%s)" % name)
        return body, k

    def convert_inline(self, s):
        out = []
        i = 0
        while i < len(s):
            n = len(s)
            c = s[i]
            if c == "$":
                if s.startswith("$$", i):
                    j = s.find("$$", i + 2)
                    j = n if j < 0 else j
                    out.append(self.display_html(s[i + 2:j], None, []))
                    i = j + 2
                    continue
                j = i + 1
                while j < n and s[j] != "$":
                    j += 2 if s[j] == "\\" else 1
                out.append(self.math(s[i + 1:j], False))
                i = j + 1
                continue
            if c == "\\":
                if s.startswith("\\(", i):
                    j = s.find("\\)", i + 2)
                    j = n if j < 0 else j
                    out.append(self.math(s[i + 2:j], False))
                    i = j + 2
                    continue
                if s.startswith("\\[", i):
                    j = s.find("\\]", i + 2)
                    j = n if j < 0 else j
                    out.append(self.display_html(s[i + 2:j], None, []))
                    i = j + 2
                    continue
                m = CMD_RE.match(s, i)
                if not m:
                    sym = s[i + 1] if i + 1 < n else ""
                    i += 2
                    if sym == "\\":
                        if s[i:i + 1] == "*":
                            i += 1
                        _, i = read_opt(s, i)
                        out.append("<br>")
                    elif sym in ACCENTS:
                        a, i = read_arg(s, i)
                        out.append(self.accent(sym, a))
                    else:
                        out.append(CONTROL.get(sym, html.escape(sym)))
                    continue
                name, star = m.group(1), m.group(2)
                i = m.end()
                while i < len(s) and s[i] in " \t\n":
                    i += 1
                if name in self.picture_macros():
                    k = self.call_end(name, s, i)
                    out.append("\x00PICI%d\x00" % self.add_picture(s[m.start():k], False, "picture"))
                    i = k
                    continue
                if name == "tikz":                           # (TikZ's short form, \tikz[...]{...}: a picture)
                    k = tikz_end(s, i)
                    if k is not None:
                        out.append("\x00PICI%d\x00" % self.add_picture(s[m.start():k], False, "tikzpicture"))
                        i = k
                        continue
                if self.expandable(name):
                    exp, k = self.expand_macro(name, s, i)
                    s = exp + s[k:]
                    i = 0
                    continue
                res = self.command(name, star, s, i, out)
                if isinstance(res, tuple):
                    s, i = res
                else:
                    i = res
                continue
            if c == "{":
                g, i = read_group(s, i)
                out.append(self.convert_inline(g))
                continue
            if c == "}":
                i += 1
                continue
            if c == "~":
                out.append("\u00a0")
                i += 1
                continue
            if s.startswith("---", i):
                out.append("\u2014")
                i += 3
                continue
            if s.startswith("--", i):
                out.append("\u2013")
                i += 2
                continue
            if s.startswith("``", i):
                out.append("\u201c")
                i += 2
                continue
            if s.startswith("''", i):
                out.append("\u201d")
                i += 2
                continue
            if c == "'":
                out.append("\u2019")
                i += 1
                continue
            if c == "`":
                out.append("\u2018")
                i += 1
                continue
            if c in "\n\t":
                out.append(" ")
                i += 1
                continue
            if c == "&":
                out.append(" ")
                i += 1
                continue
            out.append(html.escape(c))
            i += 1
        return re.sub(r"  +", " ", "".join(out))

    def accent(self, sym, a):
        a = {"\\i": "i", "\\j": "j"}.get(a, a)
        base = self.convert_inline(a) if a else ""
        if not base:
            return ""
        return unicodedata.normalize("NFC", base[0] + ACCENTS[sym] + base[1:])

    def command(self, name, star, s, i, out):
        """Handle \\name at s[i] (just after the name). Append html to out; return the new index
        or (new_string, new_index) when the rest of the string was rewritten."""
        full = name + star
        if name == "lmobilerunin":
            g, i = read_group(s, i)
            if (g or "").strip():
                out.append('<strong class="runin">%s</strong> ' % self.convert_inline(g))
            return i
        if name == "texorpdfstring":
            g, i = read_group(s, i)
            _, i = read_group(s, i)
            out.append(self.convert_inline(g or ""))
            return i
        if name == "newline":
            out.append("<br>")
            return i
        if name == "proof":
            out.append('<em class="proof-head">Proof.</em> ')
            return i
        if name in ("qed", "endproof", "qedsymbol", "QED", "blacksquare", "qquad@qed"):
            out.append('<span class="qed" aria-label="end of proof">\u220e</span>')
            return i
        if name in ("subfigure", "subfloat", "subcaptionbox"):
            o, i = read_opt(s, i)
            if name == "subcaptionbox":
                o, i = read_group(s, i)
            g, i = read_group(s, i)
            cap = (' <span class="subcap">%s</span>' % self.convert_inline(o)) if o else ""
            out.append('<span class="subfig">%s%s</span>' % (self.convert_inline(g or ""), cap))
            return i
        if name == "textgreek":
            g, i = read_group(s, i)
            out.append('<span class="greek" lang="el">%s</span>' % self.convert_inline(g or ""))
            return i
        if name in GREEK_TEXT:
            out.append(GREEK_TEXT[name])
            return i
        if name == "keyword":
            g, i = read_group(s, i)
            out.append(self.convert_inline(g or "") + "; ")
            return i
        if name == "newcounter":
            _, i = read_group(s, i)
            _, i = read_opt(s, i)
            return i
        if name in PIC_SETUP or name == "tikzstyle":
            k = i
            if name == "tikzstyle":                 # \tikzstyle{name}=[...]
                _, k = read_group(s, k)
                eq = re.match(r"\s*\+?=\s*", s[k:])
                if eq:
                    _, k = read_opt(s, k + eq.end())
            for _ in range(PIC_SETUP.get(name, 0)):
                _, k = read_arg(s, k)
            self.setup_seen(s[s.rfind("\\" + name, 0, i):k])
            return k
        if name in FORMAT:
            g, i = read_arg(s, i)
            o, c = FORMAT[name]
            out.append(o + self.convert_inline(g) + c)
            return i
        if name in DECLS:
            o, c = DECLS[name]
            out.append(o + self.convert_inline(s[i:]) + c)
            return len(s)
        if name in SIZES or full in IGNORE0 or name in IGNORE0:
            return i
        if name in ("ref", "eqref", "autoref", "cref", "Cref", "pageref", "vref", "nameref", "subref"):
            g, i = read_group(s, i)
            if name in ("pageref",):
                return i
            if name in ("cref", "Cref") and "," in g:
                out.append(", ".join(self.ref_html(k, name) for k in g.split(",")))
                return i
            kind = {"eqref": "eqref", "autoref": "autoref", "cref": "cref", "Cref": "Cref"}.get(name, "ref")
            out.append(self.ref_html(g, kind))
            return i
        if name in ("cite", "citep", "citet", "citealp", "citealt", "citeauthor", "citeyear", "citeyearpar",
                    "parencite", "textcite", "autocite", "Cite", "Citep", "Citet", "footcite", "supercite"):
            opts = []
            while True:
                o, j = read_opt(s, i)
                if o is None:
                    break
                opts.append(o)
                i = j
            g, i = read_group(s, i)
            out.append(self.cite_html(full, opts, (g or "").split(",")))
            return i
        if name == "nocite":
            _, i = read_group(s, i)
            return i
        if name == "footnote":
            _, i = read_opt(s, i)
            g, i = read_group(s, i)
            self.fn_count += 1
            k = self.fn_count
            self.pending_fn.append((k, self.convert_inline(g or "")))
            out.append('<sup class="fnref"><a href="#fn%d" id="fnref%d">%d</a></sup>' % (k, k, k))
            return i
        if name in ("footnotemark", "footnotetext"):
            _, i = read_opt(s, i)
            if name == "footnotetext":
                g, i = read_group(s, i)
                self.fn_count += 1
                self.pending_fn.append((self.fn_count, self.convert_inline(g or "")))
            self.warn("\\%s is approximated" % name)
            return i
        if name == "thanks":
            g, i = read_group(s, i)
            self.meta["thanks"].append(g or "")
            return i
        if name == "label":
            g, i = read_group(s, i)
            if g and not g.startswith(AUTO):
                out.append('<span id="%s" class="anchor"></span>' % self.sid(g))
            return i
        if name in ("url", "path"):
            g, i = read_group(s, i)
            u = (g or "").strip()
            out.append('<a href="%s">%s</a>' % (html.escape(u, quote=True), html.escape(u)))
            return i
        if name == "href":
            u, i = read_group(s, i)
            g, i = read_group(s, i)
            out.append('<a href="%s">%s</a>' % (html.escape((u or "").strip(), quote=True), self.convert_inline(g or "")))
            return i
        if name == "doi":
            g, i = read_group(s, i)
            u = (g or "").strip()
            out.append('<a href="https://doi.org/%s">doi:%s</a>' % (html.escape(u, quote=True), html.escape(u)))
            return i
        if name == "hyperref":
            o, i = read_opt(s, i)
            g, i = read_group(s, i)
            if o:
                out.append('<a href="#%s">%s</a>' % (self.sid(o), self.convert_inline(g or "")))
            else:
                _, i = read_group(s, i)
                _, i = read_group(s, i)
                g2, i = read_group(s, i)
                out.append(self.convert_inline(g2 or g or ""))
            return i
        if name in ("hyperlink", "hypertarget"):
            _, i = read_group(s, i)
            g, i = read_group(s, i)
            out.append(self.convert_inline(g or ""))
            return i
        if name == "includegraphics":
            o, i = read_opt(s, i)
            g, i = read_group(s, i)
            out.append(self.image_html((g or "").strip(), o or ""))
            return i
        if name in ("epsfbox", "epsffile"):                  # (epsf, the older way: \epsfbox{fig1.eps})
            g, i = read_group(s, i)
            out.append(self.image_html((g or "").strip(), ""))
            return i
        if name == "psfig":                                  # (psfig: \psfig{figure=fig1.eps,width=3in})
            g, i = read_group(s, i)
            f = re.search(r"(?:figure|file)\s*=\s*([^,}]+)", g or "")
            if f:
                out.append(self.image_html(f.group(1).strip(), ""))
            return i
        if name == "ensuremath":
            g, i = read_group(s, i)
            out.append(self.math(g or "", False))
            return i
        if name in ("verb", "lstinline"):
            if name == "lstinline":
                _, i = read_opt(s, i)
            if s[i:i + 1] == "*":
                i += 1
            if s[i:i + 1] == "{":
                g, i = read_group(s, i)
            else:
                d = s[i:i + 1]
                e = s.find(d, i + 1)
                g = s[i + 1:e]
                i = e + 1
            out.append("<code>%s</code>" % html.escape(g or ""))
            return i
        if name == "today":
            out.append(datetime.date.today().strftime("%B %d, %Y").replace(" 0", " "))
            return i
        if name in SYMBOLS:
            out.append(SYMBOLS[name])
            return i
        if name in ACCENTS and name.isalpha():
            a, i = read_arg(s, i)
            out.append(self.accent(name, a))
            return i
        if name in NUMBERS:
            return i + re.match(r"\s*=?\s*-?(?:\d+|\\@M+)?", s[i:]).end()
        if name in DIMS:
            m = re.match(r"\s*=?\s*-?[\d.]+\s*(true\s*)?(pt|em|ex|cm|mm|in|bp|pc|sp|dd|mu|\\[A-Za-z]+)?"
                         r"(\s*(plus|minus)\s*-?[\d.]+\s*(fil+|\w+))*", s[i:])
            return i + (m.end() if m else 0)
        if name == "font":                       # \font\eightrm=cmr8 scaled\magstep1: skipped; \eightrm then nothing
            m = re.match(r"\s*\\([A-Za-z]+)\s*=?\s*[A-Za-z0-9]+(\s*(scaled\s*(\\magstep(half|\s*\d)|\d+)|at\s*[\d.]+\s*\w+))?", s[i:])
            if m:
                self.font_names.add(m.group(1))
                return i + m.end()
        if name in self.font_names:
            return i
        if name in ("hspace", "hskip", "kern", "vskip", "vspace", "vglue", "hglue"):
            if s[i:i + 1] == "*":
                i += 1
            g, j = read_group(s, i)
            if g is not None:
                i = j
            else:
                m = re.match(r"\s*=?\s*-?[\d.]+\s*(pt|em|ex|cm|mm|in|bp|pc|sp|dd|mu|\\[A-Za-z]+)"
                             r"(\s*(plus|minus)\s*-?[\d.]+\s*\w+)*", s[i:])
                if m:
                    i += m.end()
            if name in ("hspace", "hskip", "hglue"):
                out.append(" ")
            return i
        if name in IGNORE1 or full in IGNORE1:
            _, i = read_opt(s, i)
            _, i = read_group(s, i)
            return i
        if name in IGNORE2:
            _, i = read_group(s, i)
            _, i = read_group(s, i)
            return i
        if name == "rule":                             # (a line, or a strut: its lengths are no text)
            _, i = read_opt(s, i)
            _, i = read_group(s, i)
            _, i = read_group(s, i)
            return i
        if name in ("sbox", "savebox"):                  # (a box kept, \sbox{\panel}{...}, and shown where \usebox{\panel} is)
            box, i = read_arg(s, i)
            _, i = read_opt(s, i)
            _, i = read_opt(s, i)
            g, i = read_group(s, i)
            self.boxes[(box or "").strip()] = g or ""
            return i
        if name in ("usebox", "copy", "box") and read_arg(s, i)[0].strip() in self.boxes:
            box, i = read_arg(s, i)
            return self.boxes[box.strip()] + s[i:], 0
        if name == "diagbox":                            # (a table's corner cell, the rows' name and the columns')
            _, i = read_opt(s, i)
            a, i = read_group(s, i)
            b, i = read_group(s, i)
            out.append(self.convert_inline(a or "") + " \\ " + self.convert_inline(b or ""))
            return i
        if name == "IfFileExists":
            f, i = read_group(s, i)
            yes, i = read_group(s, i)
            no, i = read_group(s, i)
            return ((yes if self.find_image(f or "") else no) or "") + s[i:], 0
        if name == "captionof":
            _, i = read_group(s, i)
            _, i = read_opt(s, i)
            g, i = read_group(s, i)
            out.append(self.convert_inline(g or ""))
            return i
        if name in ("protected@edef", "protected@xdef"):    # (a definition of LaTeX's own: nothing to show)
            i += re.match(r"\s*(?:\\[A-Za-z@]+)?", s[i:]).end()
            _, i = read_group(s, i)
            return i
        if name == "usefont":
            for _ in range(4):
                _, i = read_group(s, i)
            return i
        if name in ("crefrange", "Crefrange"):
            a, i = read_group(s, i)
            b, i = read_group(s, i)
            out.append(self.ref_html(a or "", name[:4]) + "\u2013" + self.ref_html(b or "", "ref"))
            return i
        if re.fullmatch(r"fa[A-Z][A-Za-z]*", name):       # (fontawesome's icons)
            return i
        if name in ("makebox", "framebox"):
            _, i = read_opt(s, i)
            _, i = read_opt(s, i)
            g, i = read_group(s, i)
            out.append(self.convert_inline(g or ""))
            return i
        if name in ("parbox", "raisebox", "scalebox", "textcolor", "colorbox", "rotatebox", "foreignlanguage"):
            _, i = read_opt(s, i)
            _, i = read_group(s, i)
            _, i = read_opt(s, i)
            g, i = read_group(s, i)
            out.append(self.convert_inline(g or ""))
            return i
        if name == "resizebox":
            _, i = read_group(s, i)
            _, i = read_group(s, i)
            g, i = read_group(s, i)
            out.append(self.convert_inline(g or ""))
            return i
        if name == "caption":
            _, i = read_opt(s, i)
            g, i = read_group(s, i)
            out.append(self.convert_inline(g or ""))
            return i
        if name in ("par", "item"):
            out.append(" ")
            return i
        m = self.DEF_RE.match(s, s.rfind("\\" + name, 0, i))
        if m:
            k = self.parse_definition(s, m)
            if k > m.end():
                self.setup_seen(s[m.start():k])
            return max(k, i)
        if name in ("title", "author", "authors", "date", "affiliation", "affil", "address", "institute", "institution",
                    "emailAdd", "email", "keywords", "preprint"):
            return self.meta_command(s, name, i)
        if name == "begin":
            env, j = read_group(s, i)
            env = (env or "").strip()
            try:
                end, after = env_end(s, j, env)
            except ParseError:
                self.warn("\\begin{%s} without \\end{%s}" % (env, env))
                return j
            body = s[j:end]
            if env == "math":
                out.append(self.math(body, False))
            elif env in INNER_MATH:
                out.append(self.math("\\begin{%s}%s\\end{%s}" % (env, body, env), False))
            elif env in PICTURES:
                out.append("\x00PICI%d\x00" % self.add_picture("\\begin{%s}%s\\end{%s}" % (env, body, env), False, env))
            elif env in SIZES or env in DECLS:
                out.append(self.convert_inline(body))
            else:
                blocks = self.convert_block("\\begin{%s}%s\\end{%s}" % (env, body, env))
                out.append("".join(blocks))
            return after
        if name == "end":
            _, i = read_group(s, i)
            return i
        if self.expandable(name, sty=True):               # (from the paper's own style file)
            exp, k = self.expand_macro(name, s, i)
            return exp + s[k:], 0
        self.warn("unknown command \\%s (its argument is kept as text)" % name)
        g, j = read_group(s, i, newlines=False)
        if g is not None:
            out.append(self.convert_inline(g))
            return j
        return i

    # ------------------------------------------------------------------ images
    def find_image(self, name):
        for _ in range(5):                                # (a name given by a macro of the paper's, \figfile: its text)
            m = re.match(r"\s*\\([A-Za-z@]+)\s*", name)
            d = self.macros.get(m.group(1)) if m else None
            if not d or d["nargs"]:
                break
            name = d["body"] + name[m.end():]
        name = name.replace("{", "").replace("}", "")     # ({plots/x_0.5}.png: braces keep a name's dots from LaTeX, nothing more)
        name = name.strip().strip('"')                    # ("Figures/a b.jpg": quotes, for a name with spaces)
        dirs = [self.srcdir] + [(self.srcdir / d).resolve() for d in self.graphicspath]
        for d in dirs:
            for ext in ("", ".pdf", ".png", ".jpg", ".jpeg", ".svg", ".eps", ".gif", ".ps"):
                p = d / (name + ext)
                if p.is_file():
                    return p
        return None

    def prefetch_images(self, body):
        """Every figure the paper includes starts converting now, several at once (PDF and EPS figures take a
        moment each); image_html then only waits for its own."""
        from concurrent.futures import ThreadPoolExecutor
        todo = []
        for m in re.finditer(r"\\includegraphics\s*(?:\[[^\]]*\])?\s*\{((?:[^{}]|\{[^{}]*\})+)\}", body):
            p = self.find_image(m.group(1).strip())
            if p and p not in self.image_cache and p.suffix.lower() in (".pdf", ".eps") and p not in todo:
                todo.append(p)
        if not todo:
            return
        pool = ThreadPoolExecutor(max_workers=min(8, os.cpu_count() or 4))
        for p in todo:
            self.image_cache[p] = pool.submit(self.load_image, p)
        pool.shutdown(wait=False)

    def image_html(self, name, opts):
        path = self.find_image(name)
        if path is None:
            self.warn("image not found: %s" % name)
            return '<span class="omitted">[missing image: %s]</span>' % html.escape(name)
        if path in self.image_cache:
            got = self.image_cache[path]
            if hasattr(got, "result"):                  # converting ahead of time: wait for it
                got = self.image_cache[path] = got.result()
            data, mime, natural = got
        else:
            data, mime, natural = self.load_image(path)
            self.image_cache[path] = (data, mime, natural)
        if data is None:
            return '<span class="omitted">[image: %s]</span>' % html.escape(path.name)
        style = ""
        o = dict((k.strip(), v.strip()) for k, v in re.findall(r"([A-Za-z]+)\s*=\s*([^,]+)", opts))
        w = o.get("width")
        if w:
            m = re.match(r"([\d.]*)\s*\\(textwidth|linewidth|columnwidth|hsize|paperwidth)", w)
            if m:
                style = "width:%g%%" % (100 * float(m.group(1) or 1))
            elif re.match(r"[\d.]+\s*(cm|mm|in|pt|bp|em|ex|px)$", w):
                style = "width:%s" % w.replace(" ", "").replace("bp", "pt")
        elif "scale" in o and natural:
            try:
                style = "width:%dpx" % round(natural * float(o["scale"]))
            except ValueError:
                pass
        elif natural:
            style = "width:%dpx" % round(natural)
        b64 = base64.b64encode(data).decode()
        return '<img src="data:%s;base64,%s" alt=""%s>' % (mime, b64, (' style="%s"' % style) if style else "")

    def load_image(self, path):
        suf = path.suffix.lower()
        try:
            if suf in (".png", ".jpg", ".jpeg", ".gif", ".svg"):
                data = path.read_bytes()
                mime = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
                        ".gif": "image/gif", ".svg": "image/svg+xml"}[suf]
                sz = png_size(data)
                return data, mime, (sz[0] * 96 / 144 if sz else None)
            if suf in (".eps", ".ps", ".epsf", ".epsi"):    # (PostScript, as old papers' figures are: clone.ps)
                pdf = self.build / (path.stem + "-eps.pdf")
                subprocess.run(["epstopdf", str(path), "--outfile=" + str(pdf)], capture_output=True, timeout=120)
                if not pdf.exists() and shutil.which("ps2pdf"):   # (a .ps with no bounding box: its page)
                    subprocess.run(["ps2pdf", "-dEPSCrop", str(path), str(pdf)], capture_output=True, timeout=120)
                if not pdf.exists():
                    self.warn("could not convert %s (epstopdf failed)" % path.name)
                    return None, None, None
                path, suf = pdf, ".pdf"
            if suf == ".pdf":
                dpi = 200
                prefix = self.build / ("img-%s" % hashlib.sha1(str(path).encode()).hexdigest()[:12])
                png = Path(str(prefix) + ".png")
                if shutil.which("pdftoppm"):
                    subprocess.run(["pdftoppm", "-png", "-r", str(dpi), "-f", "1", "-l", "1", "-singlefile",
                                    str(path), str(prefix)], capture_output=True, timeout=300)
                elif shutil.which("sips"):
                    dpi = 72
                    subprocess.run(["sips", "-s", "format", "png", str(path), "--out", str(png)],
                                   capture_output=True, timeout=300)
                if not png.exists():
                    self.warn("could not convert %s (install poppler's pdftoppm)" % path.name)
                    return None, None, None
                data = png.read_bytes()
                sz = png_size(data)
                return data, "image/png", (sz[0] * 96 / dpi if sz else None)
        except (OSError, subprocess.SubprocessError) as e:
            self.warn("could not read image %s: %s" % (path.name, e))
            return None, None, None
        self.warn("unsupported image type: %s" % path.name)
        return None, None, None

    # ------------------------------------------------------------------ block helpers
    def pop_footnotes(self):
        """Footnotes are collected for the notes list at the end (the page shows them in a sheet)."""
        self.all_fn.extend(self.pending_fn)
        self.pending_fn.clear()
        return []

    def notes_html(self):
        if not self.all_fn:
            return ""
        items = "".join('<li id="fn%d"><a class="fnback" href="#fnref%d" aria-label="Back to the text">%d</a>'
                        '<div class="fn-text">%s</div></li>' % (n, n, n, h) for n, h in self.all_fn)
        return ('<section class="footnotes" aria-labelledby="notes-h"><h2 id="notes-h">Notes</h2>'
                '<ol class="fnlist">%s</ol></section>' % items)

    def display_html(self, tex, number, ids, multi=False):
        ids = [k for k in ids if not k.startswith(AUTO)]
        idattr = (' id="%s"' % self.sid(ids[0])) if ids else ""
        anchors = "".join('<span id="%s" class="anchor"></span>' % self.sid(k) for k in ids[1:])
        eqno = ('<span class="eqno">(%s)</span>' % number) if number else ""
        cls = "display multi" if multi else "display"
        return '<div class="%s"%s>%s<div class="eqbody">%s</div>%s</div>' % (cls, idattr, anchors,
                                                                           self.math(tex, True), eqno)

    def math_env_html(self, env, body):
        base = env.rstrip("*")
        starred = env.endswith("*")
        ids = re.findall(r"\\label\s*\{([^}]*)\}", body)
        if base in ("equation", "displaymath", "math", "multline"):
            numbered = not starred and base in ("equation", "multline") and bool(ids)
            num = None
            tex = body
            if numbered:
                num = self.number_html(ids[0])
                tex = re.sub(r"\\tag\*?\s*\{[^}]*\}", "", tex)
            tex = self.nonum_re().sub("", tex)
            if base == "multline":
                rows = [r.strip() for r in split_top(tex, ROW_SEP) if r.strip()]
                tex = "\\begin{aligned}%s\\end{aligned}" % "\\\\".join(
                    ("&" if k == 0 else "&\\qquad ") + r for k, r in enumerate(rows))
            return self.display_html(tex, num, ids)
        arg = ""
        if base in ("alignat", "xalignat", "xxalignat"):
            g, k = read_group(body, 0)
            arg = "{%s}" % g
            body = body[k:]
        rows = []
        pending = []
        for row, sep in split_top_keep(body, ROW_SEP):
            labs = re.findall(r"\\label\s*\{([^}]*)\}", row)
            nonum = bool(self.nonum_re().search(row))
            clean = self.nonum_re().sub("", row)
            if not starred and (nonum or not row.strip()):
                pending += labs
            elif not starred:
                labs = pending + labs
                pending = []
                if labs:
                    num = self.number(labs[0]) or "??"
                    clean = re.sub(r"\\tag\*?\s*\{[^}]*\}", "", clean)
                    clean = clean.rstrip() + " \\tag{%s}" % num
            rows.append(clean + sep)
        mj_env = {"xalignat": "alignat", "xxalignat": "alignat"}.get(base, base)
        tex = "\\begin{%s*}%s%s\\end{%s*}" % (mj_env, arg, "".join(rows), mj_env)
        return self.display_html(tex, None, ids, multi=True)

    @staticmethod
    def insert_head(blocks, head):
        for k, b in enumerate(blocks):
            if b.startswith("<p"):
                j = b.index(">") + 1
                blocks[k] = b[:j] + head + " " + b[j:]
                return blocks
        return ["<p>%s</p>" % head] + blocks

    @staticmethod
    def append_qed(blocks):
        for k in range(len(blocks) - 1, -1, -1):
            if blocks[k].startswith("<p"):
                j = blocks[k].rindex("</p>")
                blocks[k] = blocks[k][:j] + '<span class="qed" aria-label="end of proof">\u220e</span>' + blocks[k][j:]
                return blocks
        return blocks + ['<p><span class="qed" aria-label="end of proof">\u220e</span></p>']

    def thm_html(self, env, info, body):
        opt, k = read_opt(body, 0)
        inner = body[k:]
        labs = []
        while True:
            m = re.match(r"\s*\\label\s*\{([^}]*)\}", inner)
            if not m:
                break
            labs.append(m.group(1))
            inner = inner[m.end():]
        name = self.convert_inline(info["title"])
        head = '<span class="thm-name">%s' % name
        if info["numbered"] and labs:
            head += " " + self.number_html(labs[0])
        head += "</span>"
        if opt:
            head += ' <span class="thm-opt">(%s)</span>' % self.convert_inline(opt)
        head += "."
        blocks = self.insert_head(self.convert_block(inner), head)
        cls = {"plain": "thm", "definition": "defn", "remark": "remark"}.get(info["style"], "thm")
        user = [l for l in labs if not l.startswith(AUTO)]
        idattr = (' id="%s"' % self.sid(user[0])) if user else ""
        return '<div class="%s"%s>%s</div>' % (cls, idattr, "".join(blocks))

    def proof_html(self, body):
        opt, k = read_opt(body, 0)
        head = '<em class="proof-head">%s.</em>' % (self.convert_inline(opt) if opt else "Proof")
        blocks = self.append_qed(self.insert_head(self.convert_block(body[k:]), head))
        return '<div class="proof">%s</div>' % "".join(blocks)

    def list_html(self, env, body):
        _, k = read_opt(body, 0)
        pieces = split_top(body[k:], r"\\item(?![A-Za-z])")
        items = []
        for it in pieces[1:]:
            label, j = read_opt(it, 0)
            blocks = self.convert_block(it[j:])
            items.append((label, blocks))
        if env.startswith("description") or env == "compactdesc":
            parts = []
            for label, blocks in items:
                parts.append("<dt>%s</dt><dd>%s</dd>" % (self.convert_inline(label or ""), "".join(blocks)))
            return '<dl class="desc">%s</dl>' % "".join(parts)
        tag = "ol" if "enum" in env else "ul"
        lis = []
        for label, blocks in items:
            if label is not None:
                blocks = self.insert_head(blocks, '<span class="item-label">%s</span>' % self.convert_inline(label))
                lis.append('<li style="list-style:none">%s</li>' % "".join(blocks))
            else:
                lis.append("<li>%s</li>" % "".join(blocks))
        return "<%s>%s</%s>" % (tag, "".join(lis), tag)

    @staticmethod
    def parse_colspec(spec):
        aligns = []
        i = 0
        while i < len(spec):
            c = spec[i]
            if c in "lcrS":
                aligns.append({"l": "left", "c": "center", "r": "right", "S": "center"}[c])
            elif c in "pmbX":
                aligns.append("left")
                if i + 1 < len(spec) and spec[i + 1] == "{":
                    i = match_brace(spec, i + 1) - 1
            elif c in "@!><":
                if i + 1 < len(spec) and spec[i + 1] == "{":
                    i = match_brace(spec, i + 1) - 1
            elif c == "*":
                try:
                    g1, j = read_group(spec, i + 1)
                    g2, j = read_group(spec, j)
                    aligns.extend(Converter.parse_colspec(g2) * int(g1))
                    i = j - 1
                except (ValueError, ParseError, TypeError):
                    pass
            i += 1
        return aligns

    def tabular_html(self, env, body):
        k = 0
        if env in ("tabular*", "tabularx", "tabulary"):
            _, k = read_group(body, k)
        _, k = read_opt(body, k)
        spec, k = read_group(body, k)
        aligns = self.parse_colspec(spec or "")
        rows = split_top(body[k:], r"\\\\\*?(?:\s*\[[^\]]*\])?|\\tabularnewline(?![A-Za-z])")
        parsed = []
        pending = None
        header_end = None
        toprule = False
        rule_re = re.compile(r"\s*\\(hline|toprule|midrule|bottomrule|cline|cmidrule|specialrule|addlinespace|"
                             r"hdashline|Xhline|endhead|endfirsthead|endfoot|endlastfoot)(?![A-Za-z])")
        for r in rows:
            while True:
                m = rule_re.match(r)
                if not m:
                    break
                cmd = m.group(1)
                r = r[m.end():]
                if cmd in ("cline", "Xhline"):
                    _, j = read_group(r, 0)
                    r = r[j:]
                elif cmd == "cmidrule":
                    r = re.sub(r"^\s*\([^)]*\)", "", r)
                    _, j = read_group(r, 0)
                    r = r[j:]
                elif cmd == "specialrule":
                    for _ in range(3):
                        _, j = read_group(r, 0)
                        r = r[j:]
                elif cmd == "addlinespace":
                    _, j = read_opt(r, 0)
                    r = r[j:]
                if cmd in ("toprule", "bottomrule", "Xhline", "specialrule"):
                    pending = "rule-thick"
                elif cmd in ("hline", "midrule", "hdashline"):
                    pending = pending or "rule"
                    if cmd == "midrule" and toprule and header_end is None:
                        header_end = len(parsed)
                if cmd == "toprule":
                    toprule = True
            if not r.strip():
                continue
            parsed.append((split_top(r, r"&"), pending))
            pending = None
        end_rule = pending
        trs = []
        for ri, (cells, rule) in enumerate(parsed):
            tag = "th" if header_end is not None and ri < header_end else "td"
            classes = []
            if rule:
                classes.append(rule)
            if ri == len(parsed) - 1 and end_rule:
                classes.append("rule-end" if end_rule == "rule-thick" else "rule-end-thin")
            tds = []
            col = 0
            for cell in cells:
                cell = cell.strip()
                span = 1
                align = aligns[col] if col < len(aligns) else "left"
                m = re.match(r"\\multicolumn\s*\{(\d+)\}", cell)
                if m:
                    span = int(m.group(1))
                    cs, j = read_group(cell, m.end())
                    content, j = read_group(cell, j)
                    a = self.parse_colspec(cs or "")
                    if a:
                        align = a[0]
                    cell = content or ""
                cell = re.sub(r"^\\multirow\s*\{[^}]*\}\s*(\[[^\]]*\])?\s*\{[^}]*\}", "", cell)
                attrs = ""
                if span > 1:
                    attrs += ' colspan="%d"' % span
                if align != "left":
                    attrs += ' style="text-align:%s"' % align
                tds.append("<%s%s>%s</%s>" % (tag, attrs, self.convert_inline(cell), tag))
                col += span
            cl = (' class="%s"' % " ".join(classes)) if classes else ""
            trs.append("<tr%s>%s</tr>" % (cl, "".join(tds)))
        if header_end:
            html_rows = "<thead>%s</thead><tbody>%s</tbody>" % ("".join(trs[:header_end]), "".join(trs[header_end:]))
        else:
            html_rows = "<tbody>%s</tbody>" % "".join(trs)
        return '<div class="table-wrap"><table>%s</table></div>' % html_rows

    def float_html(self, env, body):
        kind = "table" if "table" in env else "figure"
        k = 0
        _, k = read_opt(body, k)
        if env.startswith("wrap"):
            _, k = read_opt(body, k)
            _, k = read_group(body, k)
            _, k = read_group(body, k)
        if env in ("subfigure", "subtable"):
            _, k = read_group(body, k)
        body = body[k:]
        ids = [x for x in re.findall(r"\\label\s*\{([^}]*)\}", body) if not x.startswith(AUTO)]
        pieces = split_top(body, r"\\caption(?![A-Za-z])")
        blocks = self.convert_block(pieces[0])
        cap_ids = []
        for seg in pieces[1:]:
            if seg.startswith("*"):
                seg = seg[1:]
            _, j = read_opt(seg, 0)
            cap, j = read_group(seg, j)
            labs = []
            while True:
                m = LABEL_AT.match(seg, j)
                if not m:
                    break
                labs.append(m.group(1))
                j = m.end()
            num = self.number_html(labs[0]) if labs else ""
            cap_ids += labs + re.findall(r"\\label\s*\{([^}]*)\}", cap or "")
            if env in ("subfigure", "subtable"):
                name = "(%s)" % num if num else ""
            else:
                name = ("%s %s." % ("Table" if kind == "table" else "Figure", num)) if num else ""
            blocks.append('<figcaption><span class="capname">%s</span> %s</figcaption>'
                          % (name, self.convert_inline(cap or "")))
            blocks.extend(self.convert_block(seg[j:]))
        # the figure's own label: its caption's (after it or in it), else one outside its subfigures, else any (a
        # subfigure's label is the subfigure's)
        top = [re.match(r"\\label\s*\{([^}]*)\}", sep).group(1) for _, sep in split_top_keep(body, r"\\label\s*\{[^}]*\}") if sep]
        own = [x for x in cap_ids + top if not x.startswith(AUTO)]
        key = own[0] if own else (ids[0] if ids else None)
        idattr = (' id="%s"' % self.sid(key)) if key else ""
        return ['<figure class="float %s"%s>%s</figure>' % (kind, idattr, "".join(blocks))] + self.pop_footnotes()

    # ---- biblatex .bbl files (\entry ... \endentry)
    def biblatex_entries(self, text):
        k = text.find("\\enddatalist")
        first = text[:k] if k >= 0 else text
        entries = []
        for m in re.finditer(r"\\entry\{([^}]*)\}\{([^}]*)\}", first):
            e = first.find("\\endentry", m.end())
            body = first[m.end():e if e >= 0 else len(first)]
            fields = {}
            for f in re.finditer(r"\\field\{([^}]*)\}", body):
                v, _ = read_group(body, f.end())
                if v is not None:
                    fields.setdefault(f.group(1), v)
            for f in re.finditer(r"\\verb\{([^}]*)\}\s*\\verb\s+(.*?)\s*\\endverb", body, re.S):
                fields.setdefault(f.group(1), f.group(2).strip())
            names = {}
            for nm in re.finditer(r"\\name\{([^}]*)\}\{\d+\}\{[^}]*\}\{", body):
                g, _ = read_group(body, nm.end() - 1)
                people = []
                for person in re.finditer(r"family=\{", g or ""):
                    fam, j = read_group(g, person.end() - 1)
                    chunk = g[j:j + 400]
                    gm = re.search(r"given=\{", chunk)
                    giv = read_group(chunk, gm.end() - 1)[0] if gm else ""
                    pm = re.search(r"prefix=\{", g[max(0, person.start() - 200):person.start()])
                    people.append(((giv or "") + " " + (fam or "")).strip())
                names[nm.group(1)] = people
            entries.append(dict(key=m.group(1), type=m.group(2), f=fields, names=names))
        return entries

    def biblatex_item_html(self, e):
        f, parts = e["f"], []
        people = e["names"].get("author") or e["names"].get("editor") or []
        if people:
            ppl = people if len(people) <= 6 else people[:5] + ["et al."]
            parts.append(", ".join(ppl[:-1]) + (" and " if len(ppl) > 1 else "") + ppl[-1] if len(ppl) > 1 else ppl[0])
        if f.get("title"):
            parts.append("<em>%s</em>" % self.convert_inline(f["title"]))
        venue = f.get("journaltitle") or f.get("booktitle") or f.get("publisher") or ""
        pub = self.convert_inline(venue) if venue else ""
        if f.get("volume"):
            pub += " <strong>%s</strong>" % self.convert_inline(f["volume"])
        year = f.get("year") or (f.get("date", "")[:4])
        if year:
            pub += " (%s)" % year
        if f.get("pages") or f.get("number") and venue:
            pub += " %s" % self.convert_inline(f.get("pages") or f.get("number"))
        if pub.strip():
            parts.append(pub.strip())
        text = ", ".join(parts)
        if f.get("doi"):
            text += ', <a href="https://doi.org/%s">doi:%s</a>' % (html.escape(f["doi"], quote=True), html.escape(f["doi"]))
        if f.get("eprint"):
            text += ' [<a href="https://arxiv.org/abs/%s">arXiv:%s</a>]' % (html.escape(f["eprint"], quote=True), html.escape(f["eprint"]))
        elif f.get("url") and not f.get("doi"):
            text += ', <a href="%s">%s</a>' % (html.escape(f["url"], quote=True), html.escape(f["url"]))
        return text + "."

    def bbl_numbers(self, text):
        """Give citations LaTeX did not number (biblatex, mismatched .bbl) their order in the .bbl."""
        if "\\entry{" in text:
            keys = [e["key"] for e in self.biblatex_entries(text)]
        else:
            keys = [re.sub(r"\s", "", k) for k in re.findall(r"\\bibitem\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}", text)]
        for n, k in enumerate(keys, 1):
            self.bibcite.setdefault(k, dict(num=str(n)))

    def bibliography_html(self, text):
        if "\\entry{" in text:
            items = []
            for e in self.biblatex_entries(text):
                label = self.convert_inline(self.bibcite.get(e["key"], {}).get("num", ""))
                items.append('<li id="%s">%s<span class="reftext">%s</span></li>' % (
                    self.sid("cite:" + e["key"]), ('<span class="refnum">[%s]</span>' % label) if label else "",
                    self.biblatex_item_html(e)))
            return ('<section class="references" aria-labelledby="refs-h"><h2 id="refs-h">References</h2>'
                    '<ol class="refs">%s</ol></section>' % "".join(items))
        m = re.search(r"\\begin\{thebibliography\}", text)
        if not m:
            return ""
        body = strip_comments(text[m.end():])        # (a .bbl's own comments: INSPIRE's %%CITATION = ...;%%)
        _, j = read_group(body, 0)
        body = body[j:]
        e = body.find("\\end{thebibliography}")
        if e >= 0:
            body = body[:e]
        items = []
        # (at every \bibitem, whatever the braces before it: one reference left open does not take in all that follow)
        for it in re.split(r"\\bibitem(?![A-Za-z])", body)[1:]:
            opt, j = read_opt(it, 0)
            key, j = read_group(it, j)
            if key is None:
                continue
            txt = it[j:] if balanced(it[j:]) else drop_stray_braces(it[j:])
            txt = re.sub(r"\\penalty-?\d+", "", txt)
            txt = re.sub(r"\\(newblock|urlprefix|BibitemOpen|natexlab)(?![A-Za-z])", " ", txt)
            txt = re.sub(r"\\BibitemShut\s*\{[^}]*\}", "", txt)
            txt = re.sub(r"\\bibAnnoteFile\s*\{[^{}]*\}\s*\{[^{}]*\}", "", txt)      # (revtex's older .bst: apsrev4-1long)
            txt = re.sub(r"\\Doi\s*\{([^{}]*)\}(?=\s*\{)", lambda m: "\\href{https://doi.org/%s}" % m.group(1), txt)
            txt = re.sub(r"\\(bibinfo|bibfield)\s*\{[^}]*\}", "", txt)
            txt = re.sub(r"\\(bibnamefont|bibfnamefont|citenamefont|href@noop)(?![A-Za-z])", "", txt)
            txt = re.sub(r"\\Eprint\s*\{([^}]*)\}\s*\{([^}]*)\}", r"\\href{\1}{\2}", txt)
            key = key.strip()
            bc = self.bibcite.get(key, {})
            label = None
            if "short" not in bc and bc.get("num"):
                label = self.convert_inline(bc["num"])
            elif "short" not in bc and opt:
                label = self.convert_inline(opt)
            items.append('<li id="%s">%s<span class="reftext">%s</span></li>'
                         % (self.sid("cite:" + key),
                            ('<span class="refnum">[%s]</span>' % label) if label else "",
                            self.guarded(lambda: self.convert_inline(txt.strip()), txt, "a reference")))
        return ('<section class="references" aria-labelledby="refs-h"><h2 id="refs-h">References</h2>'
                '<ol class="refs">%s</ol></section>' % "".join(items))

    # ------------------------------------------------------------------ blocks
    BLOCK_CMD = re.compile(r"\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)(\*?)(?![A-Za-z])")

    BLOCK_IN_GROUP = re.compile(BLOCK_CMD.pattern + r"|\\(?:bibliography|printbibliography)(?![A-Za-z])|\\begin\s*\{thebibliography\}")
    LAST_COMMAND = re.compile(r"\\([A-Za-z@]+)\*?\s*((?:\[[^\]]*\]\s*|\{[^{}]*\}\s*)*)$")

    def is_argument(self, before):
        """Whether the group that follows BEFORE (the paragraph so far) is an argument of the command it ends with."""
        m = self.LAST_COMMAND.search(before)
        if not m:
            return False
        name, given = m.group(1), m.group(2).count("{")
        d = self.macros.get(name)
        if d and not d.get("delims"):
            return given < d["nargs"] - (d["default"] is not None)
        return given < (3 if name == "resizebox" else 2 if name in IGNORE2 or name in TWO_ARGS else
                        1 if name in FORMAT or name in IGNORE1 or name in ("footnote", "caption", "makebox", "thanks") else 0)

    def heading_html(self, cmd, star, s, i):
        _, i = read_opt(s, i)
        title, i = read_group(s, i)
        labs = []
        while True:
            m = LABEL_AT.match(s, i)
            if not m:
                break
            labs.append(m.group(1))
            i = m.end()
        th = self.convert_inline(title or "")
        num = self.number_html(labs[0]) if (labs and not star) else ""
        user = [l for l in labs if not l.startswith(AUTO)]
        if user:
            hid = self.sid(user[0])
        else:
            # (no label of its own: by its number, or by its title, and never another heading's: two "Standard
            # solutions" in two sections, or numbers LaTeX could not give, get ids of their own)
            n = plain_text(num) if num else ""
            hkey = ("section-" + n) if re.search(r"[A-Za-z0-9]", n) else \
                (re.sub(r"[^a-z0-9]+", "-", plain_text(title or "").lower()).strip("-") or "section")
            hid = self.fresh_id(hkey)
        if cmd == "part":
            tag, toc = "h2", 1
            num = ("Part " + num) if num else ""
        elif cmd == "chapter":
            tag, toc = "h2", 1
        elif cmd == "section":
            tag, toc = ("h3", 2) if self.have_chapters else ("h2", 1)
        elif cmd == "subsection":
            tag, toc = ("h4", 3) if self.have_chapters else ("h3", 2)
        else:
            tag, toc = ("h5", 4) if self.have_chapters else ("h4", 3)
        if toc <= 2:
            self.headings.append((toc, num, th, hid))
        cls = ' class="part"' if cmd == "part" else ""
        numh = ('<span class="secnum">%s</span> ' % num) if num else ""
        return '<%s id="%s"%s>%s%s</%s>' % (tag, hid, cls, numh, th, tag), i

    def guarded(self, read, tex, what, block=False):
        """What read() returns; where it fails, the piece's own LaTeX, shown as code (and the rest of the paper is read)."""
        try:
            return read()
        except Exception as e:                         # (a RecursionError too)
            self.warn("%s could not be read, its LaTeX is shown (%s: %s)" % (what, type(e).__name__, str(e)[:80].replace("\n", " ")))
            self.expansions = 0
            h = "<pre><code>%s</code></pre>" % html.escape(tex.strip())
            return ([h], False) if block else h

    def convert_block(self, s):
        out = []
        para = []
        state = {"cont": False}

        def flush():
            text = "".join(para).strip()
            if text:
                h = self.guarded(lambda: self.convert_inline(text).strip(), text, "a paragraph")
                if h:
                    self.just_titled = False
                    cls = ' class="cont"' if state["cont"] else ""
                    out.append("<p%s>%s</p>" % (cls, h))
                out.extend(self.pop_footnotes())
            para.clear()
            state["cont"] = False

        i = 0
        n = len(s)
        while i < n:
            c = s[i]
            if c == "\n":
                m = BLANK_RE.match(s, i)
                if m:
                    flush()
                    i = m.end()
                    continue
                para.append(c)
                i += 1
                continue
            if c == "$":
                if s.startswith("$$", i):
                    j = s.find("$$", i + 2)
                    j = n if j < 0 else j
                    if "".join(para).strip():
                        flush()
                    out.append(self.display_html(s[i + 2:j], None, []))
                    state["cont"] = True
                    i = j + 2
                    continue
                j = i + 1
                while j < n and s[j] != "$":
                    j += 2 if s[j] == "\\" else 1
                para.append(s[i:j + 1])
                i = j + 1
                continue
            if c == "{":
                try:
                    k = match_brace(s, i)
                except ParseError:
                    k = n
                if self.BLOCK_IN_GROUP.search(s, i, k) and not self.is_argument("".join(para)):
                    # ({\small \bibliography{refs}}, {\color{blue} \section{...} ...}: a heading is no part of a paragraph)
                    s = s[:i] + s[i + 1:k - 1] + s[k:]
                    n = len(s)
                    continue
                para.append(s[i:k])
                i = k
                continue
            if c != "\\":
                para.append(c)
                i += 1
                continue
            # backslash
            if s.startswith("\\(", i):
                j = s.find("\\)", i + 2)
                j = n if j < 0 else j + 2
                para.append(s[i:j])
                i = j
                continue
            if s.startswith("\\[", i):
                j = s.find("\\]", i + 2)
                j = n if j < 0 else j
                if "".join(para).strip():
                    flush()
                out.append(self.display_html(s[i + 2:j], None, []))
                state["cont"] = True
                i = j + 2
                continue
            m = CMD_RE.match(s, i)
            if not m:
                para.append(s[i:i + 2])
                i += 2
                continue
            name, star = m.group(1), m.group(2)
            j = m.end()
            if name == "verb" or name == "lstinline":
                k = j
                if name == "lstinline":
                    _, k = read_opt(s, k)
                if s[k:k + 1] == "*":
                    k += 1
                if s[k:k + 1] == "{":
                    k = match_brace(s, k)
                else:
                    e = s.find(s[k:k + 1], k + 1)
                    k = n if e < 0 else e + 1
                para.append(s[i:k])
                i = k
                continue
            if name == "par":
                flush()
                i = j
                continue
            if name == "begin":
                env, k = read_group(s, j)
                env = (env or "").strip()
                try:
                    end, after = env_end(s, k, env)
                except ParseError:
                    self.warn("\\begin{%s} without \\end{%s}" % (env, env))
                    i = k
                    continue
                body = s[k:end]
                if env != "math" and "".join(para).strip():
                    flush()                    # the text before it first: all is converted in the paper's order
                blocks, inline_cont = self.guarded(lambda: self.block_env(env, body), s[i:after], env, block=True)
                if blocks is None:
                    para.append(s[i:after])
                    i = after
                    continue
                out.extend(blocks)
                state["cont"] = inline_cont
                i = after
                continue
            mm = self.BLOCK_CMD.match(s, i)
            if mm:
                cmd = mm.group(1)
                flush()
                self.just_titled = False
                if cmd in ("paragraph", "subparagraph"):
                    _, k = read_opt(s, j)
                    title, k = read_group(s, k)
                    labels = ""                # its labels: anchors where the paragraph starts (links and \\ref land there)
                    while True:
                        lm = LABEL_AT.match(s, k)
                        if not lm:
                            break
                        labels += "\\label{%s}" % lm.group(1)
                        k = lm.end()
                    para.append("%s\\lmobilerunin{%s}" % (labels, title or ""))
                    # (a blank line after it ends no paragraph: as in LaTeX, the heading runs into the text that follows)
                    while k < len(s) and s[k] in " \t\r\n":
                        k += 1
                    i = k
                    continue
                h, k = self.heading_html(cmd, star, s, j)
                out.append(h)
                i = k
                continue
            if name == "appendix":
                flush()
                i = j
                continue
            if name in ("acknowledgments", "acknowledgements", "acknowledgment", "acknowledgement"):
                flush()
                hid = self.sid("acknowledgments")
                self.headings.append((2 if self.have_chapters else 1, "", "Acknowledgments", hid))
                out.append('<h2 id="%s">Acknowledgments</h2>' % hid)
                i = j
                continue
            if name == "maketitle":
                flush()
                out.append("\x00TITLE\x00")
                self.title_done = True
                self.just_titled = True
                i = j
                continue
            if name in ("bibliography", "printbibliography"):
                flush()
                _, k = read_opt(s, j)
                if name == "bibliography":
                    _, k = read_group(s, k)
                out.append("\x00BIB\x00")
                i = k
                continue
            if name in ("title", "author", "authors", "date", "affiliation", "affil", "address", "institute", "institution",
                        "emailAdd", "email", "keywords", "thanks", "preprint"):
                i = self.meta_command(s, name, j)
                continue
            if name == "abstract" and s[j:j + 1] in "{ \n\t":
                g, k = read_group(s, j)
                if g is not None:
                    self.meta["abstract"] = g
                    i = k
                    continue
            dm = self.DEF_RE.match(s, i)
            if dm:
                k = max(self.parse_definition(s, dm), dm.end())
                if "".join(para).strip():
                    para.append(s[i:k])        # in a paragraph: met again in its place, after the text before it
                elif k > dm.end():
                    self.setup_seen(s[i:k])
                i = k
                continue
            if self.expandable(name) or name == "textcolor":   # (\new{\section{...} ...}: the headings in its argument)
                try:
                    if name == "textcolor":
                        _, k = read_opt(s, j)
                        _, k = read_group(s, k)
                        exp, k = read_group(s, k)
                    else:
                        exp, k = self.expand_macro(name, s, j)
                except ParseError:
                    exp = None
                if exp and self.BLOCK_IN_GROUP.search(exp):
                    s = s[:i] + exp + s[k:]
                    n = len(s)
                    continue
            if name == "item":
                self.warn("\\item outside a list, near: " + re.sub(r"\s+", " ", s[max(0, i - 80):i])[-60:])
                flush()
                i = j
                continue
            para.append(s[i:j])
            i = j
        flush()
        return out

    def block_env(self, env, body):
        """Return (list of html blocks, whether following text continues the paragraph).
        (None, False) means: treat the environment as inline text."""
        base = env.rstrip("*")
        if env in VERB_ENVS:
            if env == "comment":
                return [], False
            b = body
            if env == "lstlisting":
                _, k = read_opt(b, 0)
                b = b[k:]
            if env == "minted":
                _, k = read_opt(b, 0)
                _, k = read_group(b, k)
                b = b[k:]
            return ["<pre><code>%s</code></pre>" % html.escape(b.strip("\n"))], False
        if env == "math":
            return None, False
        if env in SINGLE_MATH or base in ROW_MATH:
            return [self.math_env_html(env, body)], True
        if env in self.env_defs and env not in self.NATIVE_ENVS:
            d = self.env_defs[env]
            args = []
            k = 0
            if d["nargs"]:
                if d["default"] is not None:
                    o, k2 = read_opt(body, k)
                    args.append(d["default"] if o is None else o)
                    if o is not None:
                        k = k2
                while len(args) < d["nargs"]:
                    a, k = read_arg(body, k)
                    args.append(a or "")
            begin = d["begin"]
            for n_ in range(len(args), 0, -1):
                begin = begin.replace("#%d" % n_, args[n_ - 1])
            return self.convert_block(begin + body[k:] + d["end"]), False
        info = self.thm_info(env)
        if info:
            return [self.thm_html(env, info, body)] + self.pop_footnotes(), False
        if env == "proof":
            return [self.proof_html(body)] + self.pop_footnotes(), False
        if env in LISTS:
            return [self.list_html(env, body)] + self.pop_footnotes(), True
        if env in TABULARS:
            return [self.tabular_html(env, body)] + self.pop_footnotes(), True
        if env in INNER_MATH:                   # (a formula whose own opening was not understood: a formula still)
            return [self.display_html("\\begin{%s}%s\\end{%s}" % (env, body, env), None, [])], True
        if env in FLOATS:
            return self.float_html(env, body), False
        if env in ("center", "centering"):
            return ['<div class="center">%s</div>' % "".join(self.convert_block(body))], False
        if env in ("flushright", "raggedleft"):
            return ['<div class="flushright">%s</div>' % "".join(self.convert_block(body))], False
        if env in ("flushleft",):
            return self.convert_block(body), False
        if env in ("quote", "quotation", "verse"):
            return ["<blockquote>%s</blockquote>" % "".join(self.convert_block(body))], False
        if env == "abstract":
            if not self.title_done or self.just_titled:
                self.meta["abstract"] = body
                return [], False
            return ['<section class="abstract"><h2>Abstract</h2>%s</section>' % "".join(self.convert_block(body))], False
        if env in ("acknowledgments", "acknowledgements", "acknowledgment", "acknowledgement"):
            hid = self.sid("acknowledgments")
            self.headings.append((2 if self.have_chapters else 1, "", "Acknowledgments", hid))
            return ['<h2 id="%s">Acknowledgments</h2>' % hid] + self.convert_block(body), False
        if env == "thebibliography":
            return [self.bibliography_html("\\begin{thebibliography}" + body + "\\end{thebibliography}")], False
        if env in PICTURES:
            return ["\x00PICB%d\x00" % self.add_picture("\\begin{%s}%s\\end{%s}" % (env, body, env), False, env)], False
        if env == "minipage":
            _, k = read_opt(body, 0)
            _, k = read_opt(body, k)
            _, k = read_opt(body, k)
            _, k = read_group(body, k)
            return self.convert_block(body[k:]), False
        if env in ("multicols", "multicols*", "spacing", "adjustbox", "otherlanguage", "hyphenrules"):
            _, k = read_group(body, 0)
            return self.convert_block(body[k:]), False
        if env in TRANSPARENT:
            return self.convert_block(body), False
        self.warn("unknown environment %s (its content is kept)" % env)
        return self.convert_block(body), False

    # ------------------------------------------------------------------ pictures
    PIC_ENV_RE = re.compile(r"\\begin\s*\{(%s)\}" % "|".join(re.escape(e) for e in PICTURES))
    # and TikZ's short form, \tikz[options]{...} or \tikz[options] \draw ...; (a picture as much as the environment)
    PIC_RE = re.compile(PIC_ENV_RE.pattern + r"|(?P<tikz>\\tikz(?![A-Za-z@]))")

    def picture_macros(self):
        """The paper's macros that draw a picture: a picture environment in their body, or a call of another such
        macro, and no other environment. A call of one is drawn by LaTeX as the author wrote it (MathJax could not
        draw it, and the converter need not read what is inside: \\def, \\foreach, ##1...). A package's commands
        (a .sty sent with the paper) are left to the converter, as in running text."""
        if self._picmacros is None:
            found, call = set(), None
            while True:
                new = set()
                for k, d in self.macros.items():
                    if k in found or k in self.NATIVE or d["math_only"] or d.get("from_sty"):
                        continue
                    rest = self.each_picture(d["body"], self.PIC_RE, lambda src, env: "\x01")
                    if ("\x01" in rest or (call and call.search(rest))) and not BEGIN_ANY.search(rest):
                        new.add(k)
                if not new:
                    break
                found |= new
                call = re.compile(r"\\(%s)(?![A-Za-z@])" % "|".join(sorted(map(re.escape, found), key=len, reverse=True)))
            self._picmacros = found
            self._picre = re.compile(self.PIC_RE.pattern + ("|" + call.pattern if call else ""))
        return self._picmacros

    def each_picture(self, tex, pat, put):
        """TEX with each picture PAT finds in it (a picture environment, or a call of a picture macro) replaced by
        put(its source, its name)."""
        out, i = [], 0
        while True:
            m = pat.search(tex, i)
            if not m:
                break
            tikz = m.groupdict().get("tikz")
            end = (find_env_end(tex, m.group(1), m.end()) if m.group(1) else tikz_end(tex, m.end()) if tikz
                   else self.call_end(m.group(m.lastindex), tex, m.end()))
            if end is None:
                break
            out.append(tex[i:m.start()] + put(tex[m.start():end], m.group(1) or ("tikzpicture" if tikz else "picture")))
            i = end
        return "".join(out) + tex[i:]

    def call_end(self, name, s, i):
        """Where a call of the macro NAME ends, its arguments starting at s[i]."""
        d = self.macros[name]
        n = d["nargs"]
        if n and d["default"] is not None:
            o, k = read_opt(s, i)
            i, n = (k if o is not None else i), n - 1
        for _ in range(n):
            _, i = read_arg(s, i)
        return i

    def add_picture(self, src, inmath, env):
        """A picture for LaTeX to draw (after the body's setup met so far); its number."""
        self.pics.append({"src": src, "math": inmath, "env": env, "setup": len(self.setup or ())})
        return len(self.pics) - 1

    def setup_seen(self, text):
        """A definition or picture setting of the body, which the pictures after it may need."""
        if self.setup is not None:
            self.setup.append(text)

    def take_pictures(self, tex, inmath):
        """Pictures inside TEX set aside (for LaTeX to draw), each left as a numbered mark."""
        self.picture_macros()
        return self.each_picture(tex, self._picre, lambda src, env: "\x01PIC%d\x01" % self.add_picture(src, inmath, env))

    def draw_pictures(self, pre):
        """Draw every picture with LaTeX (the paper's own preamble; each on its own tight page by the preview
        package), as SVG (or PNG) with its size: height, depth and width in points."""
        if not self.pics:
            return []
        body, done = [], 0
        for k, p in enumerate(self.pics):
            # before each picture, the body's definitions and settings met before it, in the paper's order (a figure
            # may set its own parameters, \def\scale{2}, for a macro defined in the body)
            body += [t + "\n" for t in (self.setup or [])[done:p["setup"]]]
            done = max(done, p["setup"])
            # (a picture's own \makeatletter, a plot's .pgf: no use once it is read as the box's argument, so the @
            # a letter around it)
            at = "\\makeatletter" in p["src"]
            body.append(("\\makeatletter" if at else "") +
                        "\\sbox0{}\\sbox0{%s}\\typeout{L2MPIC %d \\the\\ht0\\space\\the\\dp0\\space\\the\\wd0}"
                        "\\begin{preview}\\usebox0\\end{preview}" % ((("$\\displaystyle %s$" % p["src"]) if p["math"] else p["src"]), k) +
                        ("\\makeatother" if at else "") + "\n")
        doc = (pre + "\n\\usepackage[active,tightpage]{preview}\n\\setlength\\PreviewBorder{0pt}\n\\begin{document}\n" +
               "".join(body) + "\\end{document}\n")
        (self.build / "l2mpics.tex").write_text(for_tex(doc))
        env = self.tex_env()
        self.info("drawing %d pictures with %s ..." % (len(self.pics), self.args.engine))
        try:
            for _ in range(4):
                r = subprocess.run([self.args.engine, "-interaction=nonstopmode", "l2mpics.tex"], cwd=self.build, env=env,
                                   stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, errors="replace", timeout=600)
                if not self.fetch_missing(r.stdout):
                    break
        except (OSError, subprocess.TimeoutExpired):
            pass
        log = (self.build / "l2mpics.log").read_text(errors="replace") if (self.build / "l2mpics.log").exists() else ""
        pdf = self.build / "l2mpics.pdf"
        sizes = {int(n) + 1: (float(h), float(d), float(w))
                 for n, h, d, w in re.findall(r"L2MPIC (\d+) (-?[\d.]+)pt\s*(-?[\d.]+)pt\s*(-?[\d.]+)pt", log)}
        pages = re.search(r"Output written on l2mpics\.pdf \((\d+) page", log)
        if not pdf.exists() or len(sizes) != len(self.pics) or not pages or int(pages.group(1)) != len(self.pics):
            self.warn("pictures could not be drawn by LaTeX (placeholders shown)")
            return [None] * len(self.pics)
        def one(k):
            h, d, w = sizes[k + 1]
            uri = None
            if shutil.which("pdftocairo"):
                f = self.build / ("pic-%d.svg" % k)
                subprocess.run(["pdftocairo", "-svg", "-f", str(k + 1), "-l", str(k + 1), str(pdf), str(f)],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
                if f.exists():
                    data, kind = f.read_bytes(), "svg+xml"
                    # a picture holding plots drawn point by point, or images, can run to megabytes as SVG: then it
                    # is drawn at 300 dpi instead (its ground clear, as the SVG's), if that is smaller
                    if len(data) > 250000:
                        p = self.build / ("pic-%d" % k)
                        subprocess.run(["pdftocairo", "-png", "-transp", "-r", "300", "-f", str(k + 1), "-l", str(k + 1),
                                        "-singlefile", str(pdf), str(p)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
                        if p.with_suffix(".png").exists() and p.with_suffix(".png").stat().st_size < len(data):
                            data, kind = p.with_suffix(".png").read_bytes(), "png"
                    uri = "data:image/%s;base64,%s" % (kind, base64.b64encode(data).decode())
            elif shutil.which("pdftoppm"):
                f = self.build / ("pic-%d" % k)
                subprocess.run(["pdftoppm", "-png", "-r", "300", "-f", str(k + 1), "-l", str(k + 1), "-singlefile", str(pdf), str(f)],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
                if f.with_suffix(".png").exists():
                    uri = "data:image/png;base64," + base64.b64encode(f.with_suffix(".png").read_bytes()).decode()
            return {"uri": uri, "h": h, "d": d, "w": w} if uri and w > 0 else None
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=min(8, os.cpu_count() or 4)) as pool:     # every picture at once
            out = list(pool.map(one, range(len(self.pics))))
        if any(p is None for p in out):
            self.warn("a picture could not be drawn (placeholder shown)")
        return out

    def place_pictures(self, drawn, page_body):
        """Put the drawn pictures back: in running text as images, in formulas as boxes of their size (the
        picture itself goes into the drawn formula, see draw_math)."""
        fs = self.font_pt()
        pictures = {}
        for item in self.math_items:
            def box(m):
                k = int(m.group(1))
                p = drawn[k] if k < len(drawn) else None
                if not p:
                    return "\\text{[picture]}"
                pictures[str(k)] = p["uri"]
                return "\\class{l2mpic-%d}{\\rule[%.4fem]{%.4fem}{%.4fem}}" % (k, -p["d"] / fs, p["w"] / fs, (p["h"] + p["d"]) / fs)
            item["tex"] = re.sub(r"\x01PIC(\d+)\x01", box, item["tex"])

        def block(m):               # (a picture in a paragraph, PICI, is inline)
            tag, k = "div" if m.group(1) == "B" else "span", int(m.group(2))
            p = drawn[k] if k < len(drawn) else None
            if not p:
                return '<%s class="omitted">[%s omitted in the HTML version]</%s>' % (tag, html.escape(self.pics[k]["env"]), tag)
            return '<%s class="l2m-pic"><img src="%s" alt="" style="width:%.3fem"></%s>' % (tag, p["uri"], p["w"] / fs, tag)
        page_body = re.sub(r"\x00PIC([BI])(\d+)\x00", block, page_body)
        self.all_fn = [(n, re.sub(r"\x00PIC([BI])(\d+)\x00", block, h)) for n, h in self.all_fn]
        self.math_pictures = pictures
        return page_body

    def font_pt(self):
        m = re.search(r"\\documentclass\s*\[([^\]]*)\]", self.preamble_text or "")
        f = re.search(r"(?<![\d.])(\d+(?:\.\d+)?)pt", m.group(1)) if m else None
        return float(f.group(1)) if f else 10.0

    # ------------------------------------------------------------------ a title block made by hand
    def hand_titlepage(self, body):
        """A title page drawn by hand (\\begin{titlepage}, no \\title): its title (the words set large), its authors
        (the line naming them) and affiliations (the lines after, each gathered under its mark: $^a$, ${}^{b}$) taken
        for the title block; the page itself dropped, its abstract kept. The same for front matter drawn by hand with
        no titlepage (centred lines before the contents or the first section, with a title set large and an abstract,
        the abstract perhaps under a heading of its own: {\\bf Abstract} and a quotation)."""
        m = re.search(r"\\begin\{titlepage\}(.*?)\\end\{titlepage\}", body, re.S)
        if m:
            a0, a1, inner = m.start(), m.end(), m.group(1)
        else:
            stop = re.search(r"\\(?:tableofcontents|newpage|clearpage|chapter|section)(?![A-Za-z])(?!\*?\s*\{\s*Abstract)", body)
            a0, a1 = 0, stop.start() if stop else 0
            inner = body[:a1]
            if not (0 < a1 < 12000 and re.search(r"\\(?:LARGE|Large|huge|Huge)(?![A-Za-z])", inner)
                    and re.search(r"\\begin\{abstract\}|" + ABS_HEAD, inner)):
                return body
        ab = re.search(r"\\begin\{abstract\}.*?\\end\{abstract\}", inner, re.S)
        keep = ab.group(0) if ab else ""
        rest = inner.replace(keep, "\n\n") if ab else inner
        h = None if ab else re.search(ABS_HEAD, rest)
        if h:                                   # the abstract under its own heading: a quotation, or the text after it
            after = rest[h.end():]
            q = re.search(r"\\begin\{(quotation|quote)\}(.*?)\\end\{\1\}", after, re.S)
            text = q.group(2) if q else re.sub(r"\\(?:begin|end)\{(?:center|flushleft|flushright|quotation|quote)\}", "", after)
            keep = "\\begin{abstract}" + text + "\\end{abstract}"
            rest = rest[:h.start()] + "\n\n" + (after[:q.start()] + after[q.end():] if q else "")
        rest = re.sub(r"\\begin\{(?:adjustwidth\*?|minipage|tabular\*?)\}(?:\s*\[[^\]]*\])*(?:\s*\{(?:[^{}]|\{[^{}]*\})*\})*|"
                      r"\\end\{(?:adjustwidth\*?|minipage|tabular\*?)\}|\\(?:begingroup|endgroup)(?![A-Za-z])|"
                      r"\\renewcommand\s*\{?\\[A-Za-z]+\}?\s*\{[^{}]*\}|"
                      r"\\(?:begin|end)\{(?:center|flushleft|flushright)\}|\\phantom\{[^{}]*\}|\\(?:centering|noindent)(?![A-Za-z])|"
                      r"\\(?:thispagestyle|pagestyle)\s*\{[^{}]*\}|\\(?:setcounter|addtocounter)\s*\{[^{}]*\}\s*\{[^{}]*\}", "\n", rest)
        rest = re.sub(r"(?<!\\)&", " ", rest)          # (a tabular's cells: a mark and its affiliation)
        rest = re.sub(r"\\(?:setstretch|linespread)\s*\{[^{}]*\}", " ", rest)
        while True:                             # (definitions written on the page: none of its lines)
            d = re.search(r"\\(?:re)?newcommand\*?\s*\{?\\[A-Za-z]+\}?\s*(?:\[\d\])?\s*(?=\{)", rest)
            if not d:
                break
            g, e = read_group(rest, d.end())
            rest = rest[:d.start()] + "\n" + (rest[e:] if g is not None else rest[d.end():])
        notes = {n for n in re.findall(r"\\(?:re)?newcommand\*?\s*\{?\\([A-Za-z]+)\}?\s*\[1\]\s*\{[^\n]*\n?(?:[^\n]*\n){0,4}?[^\n]*\\footnote", inner)}
        for n in notes:                         # (a footnote made by hand, \blfootnote{e-mail}: not the name's)
            rest = re.sub(r"\\" + n + r"\s*\{(?:[^{}]|\{[^{}]*\})*\}", "", rest)
        t = re.search(r"\\(?:LARGE|Large|huge|Huge)(?![A-Za-z])\s*", rest)
        u = None if t else re.search(r"(?m)^[ \t]*\\large\s*\\(?:bf|bfseries)(?![A-Za-z])\s*(.+?)\s*(?:\n\s*\n|\\\\|$(?![\s\S]))", rest + "\n\n")
        if u:                                   # (\large\bf Title, alone in its paragraph, no group around it)
            if not self.meta["title"] and 3 <= len(plain_text(u.group(1))) <= 400:
                self.meta["title"] = u.group(1)
            rest = rest[:u.start()] + "\n\n" + rest[u.end():]
        if not t and not u:                     # ({\large \bf Title}: a group of its own, the first on the page)
            t = re.search(r"(?<=\{)\s*\\large\s*\\(?:bf|bfseries)(?![A-Za-z])\s*", rest)
        if t:
            if rest[t.end():t.end() + 1] == "{":
                g, e = read_group(rest, t.end()); s0 = t.start()
            else:
                s0 = rest.rfind("{", 0, t.start()); g, e = read_group(rest, s0) if s0 >= 0 else (None, 0)
            if g:
                title = re.sub(r"\\(?:LARGE|Large|huge|Huge|large|bf|bfseries|textbf|sc|scshape)(?![A-Za-z])", "", g)
                title = re.sub(r"\\\\(\[[^\]]*\])?", " ", title).strip().strip("{}").strip()
                if not self.meta["title"] and 3 <= len(plain_text(title)) <= 400:
                    self.meta["title"] = title
                rest = rest[:s0] + "\n\n" + rest[e:]
        mark = r"\$\s*(?:\{\})?\^\s*\{?\s*([^${}]*?)\s*\}?\s*\$|\{\}\^\{([^{}]*)\}|\\textsuperscript\{([^{}]*)\}"
        pieces = re.split(r"\\\\(?:\[[^\]]*\])?|\\vskip\s*-?[\d.]+\s*[a-z]*|\\vspace\*?\{[^{}]*\}|\\(?:big|med|small)skip(?![A-Za-z])|"
                          r"\\par(?![A-Za-z])|\n\s*\n", rest)
        lines, alone = [], ""
        for p in pieces:
            p = alone + p
            mk = re.search(mark, p)
            txt = re.sub(r"\s+", " ", plain_text(re.sub(mark, " ", p))).strip(" ,;")
            alone = p if mk and not txt else ""       # (a mark on a line of its own: the next line's)
            if len(txt) >= 2:
                lines.append((next((x for x in mk.groups() if x), None) if mk and re.fullmatch(r"[\s{]*(?:\\(?:small|footnotesize|scriptsize|normalsize|it|em|textit|textrm)(?![A-Za-z])[\s{]*)*", p[:mk.start()]) else None, txt, p))
        known = [a.split()[-1] for a in (getattr(self.args, "fallback_authors", "") or "").split(";") if a.strip()]
        at = next((i for i, l in enumerate(lines) if known and any(k in l[1] for k in known)), 0 if lines else None)
        if at is None:
            return body[:a0] + keep + body[a1:]
        after = at + 1
        if not self.meta["authors"]:
            parts, marks = [], {}
            line = lines[at][2].strip()
            while not balanced(line) and after < len(lines) and any(k in lines[after][1] for k in known):
                line += " " + lines[after][2].strip()       # ({\bf A, B, \\ C and D}: the names go on)
                after += 1
            if not balanced(line):
                line = drop_stray_braces(line)
            w = re.match(r"\{\s*(?:\\(?:bf|bfseries|large|Large|sc|scshape|normalsize)(?![A-Za-z])\s*)+", line)
            if w:                               # ({\bf A, B and C}: the font the whole line's, not the first name's)
                try:
                    g, e = read_group(line, 0)
                except ParseError:                     # (a line of a longer group)
                    g, e = None, 0
                if g is not None and not line[e:].strip():
                    line = line[w.end():e - 1]
            for x in split_names(line):
                mk = re.search(mark, x)
                name = re.sub(r"\s+", " ", re.sub(mark, "", x)).strip()
                if name:
                    if mk:
                        marks[len(parts)] = clean_mark(next(y for y in mk.groups() if y))
                    parts.append(name)
            if parts and all(len(plain_text(x)) < 80 and balanced(x) for x in parts):
                self.meta["authors"], self.meta["author_marks"] = parts, marks
        if not self.meta["affil"]:
            groups, gm = [], {}
            for mk, txt, p in lines[after:]:
                if not mk and EMAIL_LINE.fullmatch(txt):      # (the e-mails: their own line, not an affiliation's)
                    self.meta["email"].append(re.sub(mark, " ", p).strip())
                    continue
                if mk or not groups:
                    if mk:
                        gm[len(groups)] = clean_mark(mk)
                    groups.append(txt)
                else:
                    groups[-1] += ", " + txt
            keep_i = [i for i, g in enumerate(groups) if len(g) < 300]
            self.meta["affil"] = [groups[i] for i in keep_i]
            self.meta["affil_marks"] = {n: gm[i] for n, i in enumerate(keep_i) if i in gm}
        return body[:a0] + keep + body[a1:]

    def find_handmade_title(self, body):
        """A paper without \\title often sets its title by hand before the abstract, as a group in a large size
        ({\\LARGE \\bf ...}), usually followed by the authors in bold: taken as title and authors, and dropped."""
        if self.meta["title"]:                  # (found on a title page drawn by hand)
            return body
        stop = min([k for k in (body.find("\\begin{abstract}"), body.find("\\section")) if k >= 0] or [min(len(body), 6000)])
        head = body[:stop]
        m = re.search(r"\{\s*\\(?:LARGE|Large|huge|Huge)(?![A-Za-z])", head)
        if not m:
            return body
        g, end = read_group(head, m.start())
        if g is None:
            return body
        title = re.sub(r"\\(?:LARGE|Large|huge|Huge|large|bf|bfseries|textbf|sc|scshape)(?![A-Za-z])", "", g).strip()
        title = re.sub(r"\\\\(\[[^\]]*\])?", " ", title)
        if not (3 <= len(plain_text(title)) <= 400):
            return body
        self.meta["title"] = title
        cut = [(m.start(), end)]
        a = re.compile(r"\{\s*\\(?:bf|bfseries|large|Large|sc|scshape)(?![A-Za-z])").search(head, end)
        if a and a.start() - end < 600:
            ag, aend = read_group(head, a.start())
            if ag:
                names = re.sub(r"^\s*\\(?:bf|bfseries|large|Large|sc|scshape)(?![A-Za-z])", "", ag).strip()
                parts, depth, inmath, cur = [], 0, False, ""
                for ch in names:
                    if ch == "$":
                        inmath = not inmath
                    elif ch == "{":
                        depth += 1
                    elif ch == "}":
                        depth -= 1
                    if ch == "," and depth == 0 and not inmath:
                        parts.append(cur); cur = ""
                    else:
                        cur += ch
                parts.append(cur)
                parts = [re.sub(r"^\s*and\s+", "", x).strip() for x in parts]
                parts = [y.strip() for x in parts for y in re.split(r"\s+and\s+|\\and(?![A-Za-z])", x) if y.strip()]
                if parts and all(len(plain_text(x)) < 80 for x in parts):
                    self.meta["authors"].extend(parts)
                    cut.append((a.start(), aend))
        for s0, e0 in reversed(cut):
            body = body[:s0] + body[e0:]
        return body

    # ------------------------------------------------------------------ title block
    def fallbacks(self):
        """A title page drawn by hand (no \\title or \\author): the title and authors given instead (arXiv's, from the library)."""
        m = self.meta
        if not m["title"] and getattr(self.args, "fallback_title", None):
            m["title"] = self.args.fallback_title
        if not m["authors"] and getattr(self.args, "fallback_authors", None):
            m["authors"] = [a.strip() for a in self.args.fallback_authors.split(";") if a.strip()]

    def meta_html(self, tex):
        """A piece of the title page as HTML; where it cannot be read, its plain text."""
        try:
            return self.convert_inline(tex)
        except Exception as e:
            self.warn("a part of the title page could not be read (%s: %s)" % (type(e).__name__, str(e)[:60]))
            self.expansions = 0
            return html.escape(plain_text(tex))

    def title_block(self):
        self.fallbacks()
        m = self.meta
        if not (m["title"] or m["authors"] or m["abstract"]):
            return ""
        parts = ['<header class="titleblock">']
        parts.append('<l2m-slot name="settings"></l2m-slot><l2m-slot name="kicker"></l2m-slot>')
        title = self.args.title or m["title"]
        if title:
            parts.append("<h1>%s</h1>" % (html.escape(title) if self.args.title else self.meta_html(title)))
        parts.append('<div class="titlemeta">')
        if m["authors"]:
            names = []
            marked = bool(m["author_marks"]) and bool(m["affil_marks"])
            for k, a in enumerate(m["authors"]):
                ah = self.meta_html(a).strip()
                if marked and k in m["author_marks"]:
                    # (the institutions' marks first, then any note's, as written: Name\worksat{..}\footnote{..})
                    fm = re.search(r'((?:<sup class="fnref">.*?</sup>)+)$', ah, re.S)
                    mark = "<sup>%s</sup>" % html.escape(m["author_marks"][k])
                    ah = ah[:fm.start()] + mark + fm.group(1) if fm else ah + mark
                names.append(ah)
            joined = ""
            for k, a in enumerate(names):
                if k == 0:
                    joined = a
                elif re.match(r"(and|&amp;)\s", re.sub(r"<[^>]+>", "", a)):
                    joined += " " + a
                else:
                    joined += ", " + a
            parts.append('<p class="authors">%s</p>' % joined)
        for k, a in enumerate(m["affil"]):
            mk = m["affil_marks"].get(k) if marked_affil(m) else None
            parts.append('<p class="affil">%s%s</p>' % ("<sup>%s</sup> " % html.escape(mk) if mk else "", self.meta_html(a)))
        for e in m["email"]:
            parts.append('<p class="email">%s</p>' % self.meta_html(e))
        if m["date"] and m["date"].strip():
            parts.append('<p class="date">%s</p>' % self.meta_html(m["date"]))
        for t in m["thanks"]:
            parts.append('<p class="thanks">%s</p>' % self.meta_html(t))
        parts.append("</div>")
        if m["abstract"]:
            parts.append('<section class="abstract" aria-labelledby="abstract-h"><h2 id="abstract-h">Abstract</h2>%s</section>'
                         % "".join(self.convert_block(m["abstract"])))
        if m["keywords"]:
            parts.append('<p class="keywords"><strong>Keywords:</strong> %s</p>' % self.meta_html(m["keywords"]))
        parts.append("\x00TOC\x00")
        parts.append("</header>")
        return "".join(parts)

    def toc_html(self):
        if len(self.headings) < 2:
            return ""
        toc = []
        open_sub = False
        top = min(h[0] for h in self.headings)
        for level, num, th, hid in self.headings:
            link = '<a href="#%s"><span class="tocnum">%s</span>%s</a>' % (hid, num, th)
            if level == top:
                if open_sub:
                    toc.append("</ol></li>")
                toc.append("<li>%s<ol>" % link)
                open_sub = True
            else:
                toc.append("<li>%s</li>" % link)
        if open_sub:
            toc.append("</ol></li>")
        inner = "".join(toc).replace("<ol></ol>", "")
        return '<details class="toc"><summary>Contents</summary><ol>%s</ol></details>' % inner

    # ------------------------------------------------------------------ main
    def run(self):
        raw = self.src.read_text(errors="replace")
        from harvmac import is_harvmac, harvmac_to_latex
        if is_harvmac(raw):                   # a plain-TeX paper in harvmac: as LaTeX first
            self.info("harvmac: read as LaTeX")
            raw = harvmac_to_latex(raw)
        raw = modern_class(raw, self.srcdir)
        text = strip_comments(raw)
        text = self.inline_inputs(text, self.srcdir)
        text = re.sub(r"\\iffalse(?![A-Za-z]).*?\\fi(?![A-Za-z])", "", text, flags=re.S)
        b = text.find("\\begin{document}")
        e = text.rfind("\\end{document}")
        if b < 0:
            sys.exit("epsilon_convert: no \\begin{document} found")
        pre = text[:b]
        body = text[b + len("\\begin{document}"):(e if e > b else len(text))]
        self.parse_preamble(pre)
        self.preamble_text = pre
        # aliases of definition commands, e.g. \let\newc\newcommand or \def\nc{\newcommand}
        defcmds = {"\\newcommand", "\\renewcommand", "\\providecommand", "\\def", "\\DeclareMathOperator"}
        aliases = {k: d["body"].strip() for k, d in self.macros.items() if d["body"].strip() in defcmds}
        # (a driver asked for by name, [dvipdfmx], stops pdflatex at hyperref: left out, each engine knows its own)
        pre = re.sub(r"(\\(?:documentclass|usepackage|RequirePackage)\s*\[)([^\]]*)\]",
                     lambda m: m.group(1) + re.sub(r"(?:^|(?<=,))\s*(?:dvipdfmx?|dvips|dvipdf|dviout|platex|uplatex)\s*(?:,|$)", "", m.group(2)) + "]", pre)
        pre_c, body_c = pre, body      # what LaTeX compiles: the author's source, untouched apart from labels (and pictures)
        if aliases:
            pat = re.compile(r"\\(%s)(?![A-Za-z@])" % "|".join(map(re.escape, aliases)))
            self.parse_preamble(pat.sub(lambda m: aliases[m.group(1)], pre))
            body = pat.sub(lambda m: aliases[m.group(1)], body)
        body = drop_stray_braces(self.open_empheq(body))
        self.scan_definitions(body)
        body = self.add_auto_labels(self.expand_env_shortcuts(body))
        body_c = self.add_auto_labels(self.expand_env_shortcuts(self.open_empheq(body_c)))
        # the pictures, empty boxes in what LaTeX compiles for the numbers (they are drawn on their own, draw_pictures;
        # TikZ and pgfplots took most of the run): but for one holding a label, which keeps its place in the numbering
        body_c = self.each_picture(body_c, self.PIC_ENV_RE, lambda src, env: src if "\\label" in src else "\\rule{1pt}{1pt}")
        tmp = None
        if self.args.keep_build:
            self.build = Path(self.args.keep_build).resolve()
            self.build.mkdir(parents=True, exist_ok=True)
        else:
            tmp = tempfile.mkdtemp(prefix="epsilon-")
            self.build = Path(tmp)
        try:
            aux, bbl = self.compile(pre_c + "\\begin{document}" + body_c + "\\end{document}\n", "l2mdoc")
            self.parse_aux(aux)
            if bbl:
                self.bbl_numbers(bbl)
            # subequations only affects numbering, which LaTeX already did; authors sometimes let it cross items
            body = re.sub(r"\\(begin|end)\s*\{subequations\}", "", body)
            if not re.search(r"\\title\s*[\[{]", text):
                try:
                    body = self.find_handmade_title(self.hand_titlepage(body))
                except ParseError as e:                # (the title and authors: then the ones given, arXiv's)
                    self.warn("the title page could not be read (%s)" % str(e)[:80])
            # a spacing set by hand (\parskip = .2\baselineskip, \tabcolsep=3pt): nothing to show
            body = re.sub(r"\\[A-Za-z]*(?:skip|sep|indent)\s*=\s*-?[\d.]+\s*(?:\\[A-Za-z]+|pt|cm|mm|em|ex|in|bp|sp)?"
                          r"(?:\s*(?:plus|minus)\s*-?[\d.]+\s*(?:\\[A-Za-z]+|pt|cm|mm|em|ex|in|bp|sp|fil+))*", "", body)
            self.prefetch_images(body)
            self.setup = []
            blocks = self.convert_block(body)
            refs = self.bibliography_html(bbl) if bbl else ""
            titleblock = self.title_block()
            toc = self.toc_html()
            page_body = "\n".join(blocks)
            if "\x00TITLE\x00" in page_body:
                page_body = page_body.replace("\x00TITLE\x00", titleblock, 1).replace("\x00TITLE\x00", "")
            else:
                page_body = titleblock + page_body
            page_body = page_body.replace("\x00TOC\x00", toc)
            if "\x00BIB\x00" in page_body:
                page_body = page_body.replace("\x00BIB\x00", refs, 1).replace("\x00BIB\x00", "")
            elif refs and "thebibliography" not in body:
                page_body += refs
            self.pop_footnotes()
            page_body = self.place_pictures(self.draw_pictures(pre_c), page_body)
            notes = self.notes_html()
            if notes:
                k = page_body.find('<section class="references"')
                page_body = (page_body[:k] + notes + page_body[k:]) if k >= 0 else page_body + notes
            doc = self.document(page_body)
            folder = Path(self.args.output) if self.args.output else self.src.with_suffix(".l2m")
            cache = None if self.args.no_math else draw_math(doc, self.warn, self.info)
            save_doc(doc, folder, cache)
            self.info("wrote %s (%d formulas, %d footnotes)" % (folder, len(doc["math"]["items"]), len(doc["footnotes"])))
            if self.args.html:
                from epsilon_render import bundle
                bundle(doc, cache, Path(self.args.html), artifact=self.args.artifact, info=self.info,
                       notes=json.loads(Path(self.args.notes).read_text()) if self.args.notes else None)
        finally:
            if tmp:
                shutil.rmtree(tmp, ignore_errors=True)
        if self.warnings and not self.args.quiet:
            print("warnings:", file=sys.stderr)
            for msg, count in sorted(self.warnings.items()):
                print("  " + msg + ("  (x%d)" % count if count > 1 else ""), file=sys.stderr)

    def affil_data(self):
        """The affiliations as data: each its mark (None when the paper shows none) and plain text (a line break a
        comma), and, parallel to the authors, each author's marks."""
        m, marked = self.meta, marked_affil(self.meta)
        def text(a):
            a = re.sub(r"\\\\(?:\[[^\]]*\])?|\\(?:newline|par)(?![A-Za-z])", ", ", self.NOTE_GROUP.sub("", a))
            t = re.sub(r"\s*&\s*,\s*", " & ", re.sub(r"\\([&%$#_])", r"\1", plain_text(a)))
            return re.sub(r"\s*,(?:\s*,)+", ",", re.sub(r"\s+,", ",", t)).strip(" ,")
        affs = [{"mark": m["affil_marks"].get(k) if marked else None, "text": text(a)} for k, a in enumerate(m["affil"])]
        affs = [x for k, x in enumerate(affs) if x["text"] and (x["mark"] or x not in affs[:k])]   # (unmarked, once each)
        return {"affiliations": affs,
                "authorAffiliations": [[x for x in re.split(r"[,\s]+", m["author_marks"].get(k, "")) if x] if marked else []
                                       for k in range(len(m["authors"]))]}

    def document(self, page_body):
        """Everything the page needs, independent of the viewer: see DOCUMENT.md."""
        def enc(h):
            return re.sub(r"\x00M(\d+)\x00", r'<l2m-math n="\1"></l2m-math>', h)
        body = wrap_greek(enc(page_body))
        if "\x00" in body:
            self.warn("internal: unresolved placeholder in the page")
            body = body.replace("\x00", "")
        macros, packages = self.mathjax_config()
        self.fallbacks()
        return {
            "format": DOC_FORMAT, "version": DOC_VERSION, "converter": __version__,
            "source": self.src.name, "engine": self.args.engine,
            "title": self.args.title or plain_text(self.meta["title"] or self.src.stem),
            # (the names alone: the notes written with them, e-mails and thanks, are the title's, not names)
            "authors": [re.sub(r"^(and|&)\s+", "", plain_text(re.sub(r"(?<!\\)\\[,;:! ](?<!\\\\ )", " ", re.sub(r"\\orcid(?:link)?\s*\{[^{}]*\}", "", self.NOTE_GROUP.sub("", a)))).strip().rstrip(",").strip())
                        for a in self.meta["authors"]],
            **self.affil_data(),
            "kicker": self.args.kicker, "lang": self.args.lang,
            "body": body,
            "headings": [{"level": l, "number": n, "html": enc(t), "id": i} for l, n, t, i in self.headings],
            "labels": {k: {"number": v, "id": self.id_map.get(k)}
                       for k, v in self.labels.items() if not k.startswith(AUTO)},
            "footnotes": [{"n": n, "html": enc(h)} for n, h in self.all_fn],
            "math": math_section(self.math_items, macros, packages, getattr(self, "math_pictures", None)),
            "warnings": dict(self.warnings),
        }



def draw_math(doc, warn=None, info=None):
    """Draw every formula of a document once with MathJax in node: the math.json cache (see DOCUMENT.md)."""
    m = doc["math"]
    tmp = Path(tempfile.mkdtemp(prefix="epsilon-math-"))
    job, res = tmp / "job.json", tmp / "out.json"
    job.write_text(json.dumps({"items": m["items"], "macros": m["macros"], "packages": m["packages"]}))
    if info:
        info("drawing %d formulas ..." % len(m["items"]))
    try:
        r = subprocess.run(["node", str(HERE / "render_math.js"), str(job), str(res)],
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=1200)
    except FileNotFoundError:
        sys.exit("epsilon_convert: node not found; install Node.js")
    if r.returncode != 0 or not res.exists():
        sys.exit("epsilon_convert: math rendering failed:\n" + r.stdout[-3000:])
    out = json.loads(res.read_text())
    shutil.rmtree(tmp, ignore_errors=True)
    if warn:
        for e in out["errors"]:
            warn("math error: %s  in  %s" % (e["message"], e["tex"][:100].replace("\n", " ")))
        for k in out["undefined"]:
            warn("math uses an undefined macro (shown in red): %s" % m["items"][k]["tex"][:100].replace("\n", " "))
    svg = out["out"]
    if m.get("pictures"):
        svg = [put_pictures(x, m["pictures"]) for x in svg]
    svg = [slim_svg(x) for x in svg]
    return {"format": "l2m-math", "version": 1, "key": m.get("key"), "mathjax": mathjax_version(),
            "svg": svg, "cache": out["cache"], "css": out["css"]}


# What MathJax writes into a drawing that nothing reads once it is in a page: the namespaces (a drawing set into HTML
# has them anyway), the old spelling of a glyph's link (xlink:href, now href), and the kind of each node, except
# those MathJax's own styles look for (an error, a table, an action). A tenth less to send; the same on the screen.
SLIM_KEEP = ("merror", "mtable", "maction")


def slim_svg(svg):
    svg = svg.replace(' xmlns="http://www.w3.org/2000/svg"', "").replace(' xmlns:xlink="http://www.w3.org/1999/xlink"', "")
    svg = svg.replace(" xlink:href=", " href=")
    svg = re.sub(r' data-mjx-texclass="[^"]*"', "", svg)
    return re.sub(r' data-mml-node="([^"]*)"', lambda m: m.group(0) if m.group(1) in SLIM_KEEP else "", svg)


def put_pictures(svg, pictures):
    """A formula holding pictures: each was drawn as a box of its size (\\class{l2mpic-N}{\\rule...}); the box
    becomes the picture (drawn upright: MathJax's drawing is flipped upside down)."""
    def swap(m):
        k = m.group(1)
        uri = pictures.get(k)
        r = re.search(r'<rect[^>]*?width="([\d.]+)" height="([\d.]+)"[^>]*></rect>', m.group(2))
        if not uri or not r:
            return m.group(0)
        w, h = r.group(1), r.group(2)
        img = ('<g transform="translate(0,%s) scale(1,-1)"><image href="%s" x="0" y="0" width="%s" height="%s" '
               'preserveAspectRatio="none"></image></g>' % (h, uri, w, h))
        return m.group(0).replace(r.group(0), img)
    return re.sub(r'<g data-mml-node="mpadded" class="\s*l2mpic-(\d+)"[^>]*>(.*?</rect>)', swap, svg, flags=re.S)


def mathjax_version():
    try:
        return json.loads((HERE / "node_modules" / "mathjax-full" / "package.json").read_text())["version"]
    except (OSError, ValueError, KeyError):
        return None


def load_math(folder, doc):
    """The document's math.json, if it was drawn from exactly these formulas."""
    f = Path(folder) / "math.json"
    try:
        c = json.loads(f.read_text())
    except (OSError, ValueError):
        return None
    ok = (c.get("format") == "l2m-math" and c.get("key") and c.get("key") == doc["math"].get("key")
          and len(c.get("svg", [])) == len(doc["math"]["items"]))
    return c if ok else None

def math_section(items, macros, packages, pictures=None):
    """The document's formulas; `key` fingerprints them, so a cache of rendered formulas can be checked.
    `pictures`: the pictures drawn by LaTeX that formulas hold (by number; see draw_math)."""
    m = {"items": items, "macros": macros, "packages": packages}
    if pictures:
        m["pictures"] = pictures
        if "html" not in packages:
            packages.append("html")
    m["key"] = hashlib.sha1(json.dumps(m, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:20]
    return m

IMAGE_EXT = {"image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/svg+xml": "svg"}


def save_doc(doc, folder, cache=None):
    """Write the document as FOLDER/paper.json, its images as files in FOLDER/images/, and the drawn
    formulas (if given) as FOLDER/math.json."""
    folder.mkdir(parents=True, exist_ok=True)
    if cache is not None:
        (folder / "math.json").write_text(json.dumps(cache, ensure_ascii=False))
    elif (folder / "math.json").exists():
        (folder / "math.json").unlink()
    (folder / "images").mkdir(exist_ok=True)

    def extract(m):
        mime, data = m.group(1), base64.b64decode(m.group(2))
        name = "%s.%s" % (hashlib.sha1(data).hexdigest()[:16], IMAGE_EXT.get(mime, "bin"))
        (folder / "images" / name).write_bytes(data)
        return 'src="images/%s"' % name

    pat = re.compile(r'src="data:([\w/+.-]+);base64,([A-Za-z0-9+/=]+)"')
    doc = dict(doc, body=pat.sub(extract, doc["body"]),
               footnotes=[dict(f, html=pat.sub(extract, f["html"])) for f in doc["footnotes"]])
    # the pictures inside formulas, as files too: drawn into math.json, they are not also sent in paper.json
    pics = doc["math"].get("pictures")
    if pics:
        doc["math"] = dict(doc["math"], pictures={k: pat.sub(extract, 'src="%s"' % v)[5:-1] for k, v in pics.items()})
    (folder / "paper.json").write_text(json.dumps(doc, ensure_ascii=False, indent=1))


def load_doc(path):
    """Read a document written by save_doc (the folder, or its paper.json)."""
    path = Path(path)
    folder = path if path.is_dir() else path.parent
    doc = json.loads((folder / "paper.json" if path.is_dir() else path).read_text())
    if doc.get("format") != DOC_FORMAT:
        sys.exit("epsilon_convert: %s is not an Epsilon document" % path)
    if doc.get("version", 0) > DOC_VERSION:
        sys.exit("epsilon_convert: %s uses document version %s; this tool reads up to %d"
                 % (path, doc.get("version"), DOC_VERSION))
    mime = {v: k for k, v in IMAGE_EXT.items()}

    def inline(m):
        f = folder / "images" / m.group(1)
        return 'src="data:%s;base64,%s"' % (mime.get(m.group(2), "application/octet-stream"),
                                            base64.b64encode(f.read_bytes()).decode())

    pat = re.compile(r'src="images/([0-9a-f]{16}\.(\w+))"')
    doc["body"] = pat.sub(inline, doc["body"])
    for f in doc["footnotes"]:
        f["html"] = pat.sub(inline, f["html"])
    doc["math"]["pictures"] = picture_uris(doc["math"].get("pictures"), folder)
    return doc


def picture_uris(pics, folder):
    """The pictures inside formulas (paper.json's math.pictures) as data: URIs, those kept as files in FOLDER/images/
    read in (a document written before they were files has them as URIs already)."""
    if not pics:
        return pics
    mime = {v: k for k, v in IMAGE_EXT.items()}
    out = {}
    for k, v in pics.items():
        f = Path(folder) / v if not v.startswith("data:") else None
        out[k] = ("data:%s;base64,%s" % (mime.get(f.suffix[1:], "application/octet-stream"), base64.b64encode(f.read_bytes()).decode())
                  if f and f.is_file() else v)
    return out


def main():
    ap = argparse.ArgumentParser(description="Convert a LaTeX article into an Epsilon document (paper.json, "
                                             "figures and drawn formulas), optionally also a one-file HTML page.")
    ap.add_argument("input", help="the main .tex file")
    ap.add_argument("-o", "--output", metavar="DIR", help="the document folder (default: paper.l2m next to paper.tex)")
    ap.add_argument("--html", metavar="FILE", help="also write a one-file page (the same as epsilon_render.py DIR -o FILE)")
    ap.add_argument("--artifact", action="store_true",
                    help="with --html: write a page fragment without <html>/<head>/<body>, for a Claude artifact")
    ap.add_argument("--notes", metavar="FILE", help="with --html: marks and notes the page carries (see epsilon_render.py --notes)")
    ap.add_argument("--kicker", help='small line above the title, for example "Draft"')
    ap.add_argument("--title", help="override the title")
    ap.add_argument("--fallback-title", help="the title when the source has none of its own (a title page drawn by hand)")
    ap.add_argument("--fallback-authors", help="the authors, separated by ';', when the source names none")
    ap.add_argument("--engine", default="pdflatex", choices=["pdflatex", "xelatex", "lualatex"],
                    help="LaTeX engine used to obtain the numbering (default: pdflatex)")
    ap.add_argument("--keep-build", metavar="DIR", help="keep the LaTeX build files in DIR (for debugging)")
    ap.add_argument("--no-math", action="store_true",
                    help="do not draw the formulas into math.json (the viewer then draws them in the browser)")
    ap.add_argument("--lang", default="en", help="language code of the paper (default: en)")
    ap.add_argument("--save-doc", metavar="DIR", help=argparse.SUPPRESS)       # older name of -o
    ap.add_argument("-q", "--quiet", action="store_true", help="print nothing but errors")
    args = ap.parse_args()
    # the older command line: -o paper.html wrote the page; keep that working (document next to it)
    if args.output and args.output.endswith((".html", ".htm")):
        args.html = args.html or args.output
        args.output = args.save_doc or str(Path(args.output).with_suffix(".l2m"))
    elif args.save_doc and not args.output:
        args.output = args.save_doc
    Converter(args).run()

if __name__ == "__main__":
    main()
