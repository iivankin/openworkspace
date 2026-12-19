// Inputs for tiptap-probe.mjs. Paste samples marked "synthesized" were written from
// public knowledge of each app's clipboard HTML, not captured from a real clipboard.
const word = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta name=Generator content="Microsoft Word 15"><style><!-- p.MsoNormal {margin:0cm;} --></style></head><body lang=EN-US style='tab-interval:36.0pt'><!--StartFragment--><p class=MsoNormal><b><span style='font-size:12.0pt;font-family:"Calibri",sans-serif'>Bold<o:p></o:p></span></b></p><p class=MsoNormal><span style='font-size:12.0pt'>Plain <i>italic</i> and <u>under</u>&nbsp;<o:p></o:p></span></p><p class=MsoListParagraphCxSpFirst style='text-indent:-18.0pt;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='font-family:Symbol'><span style='mso-list:Ignore'>·<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; </span></span></span><![endif]>First item<o:p></o:p></p><p class=MsoListParagraphCxSpLast style='text-indent:-18.0pt;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='font-family:Symbol'><span style='mso-list:Ignore'>·<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; </span></span></span><![endif]>Second item<o:p></o:p></p><p class=MsoNormal><a href="https://example.com/doc">A link</a><o:p></o:p></p><p class=MsoNormal><img width=20 height=20 src="file:///C:/Users/ann/AppData/Local/Temp/msohtmlclip1/01/clip_image001.png"><o:p></o:p></p><!--EndFragment--></body></html>`;
const gdocs = `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-3f2a1b7c-7fff-1234-5678-9abcdef01234"><p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;"><span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;background-color:transparent;font-weight:700;font-style:normal;font-variant:normal;text-decoration:none;vertical-align:baseline;white-space:pre;white-space:pre-wrap;">Bold</span><span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;background-color:transparent;font-weight:400;font-style:italic;font-variant:normal;text-decoration:none;vertical-align:baseline;white-space:pre;white-space:pre-wrap;"> italic </span><span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;font-weight:400;font-style:normal;text-decoration:underline;-webkit-text-decoration-skip:none;text-decoration-skip-ink:none;vertical-align:baseline;white-space:pre;white-space:pre-wrap;">under</span></p><br><ul style="margin-top:0;margin-bottom:0;padding-inline-start:48px;"><li dir="ltr" style="list-style-type:disc;font-size:11pt;font-family:Arial,sans-serif;" aria-level="1"><p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;" role="presentation"><span style="font-size:11pt;font-family:Arial,sans-serif;font-weight:400;white-space:pre;white-space:pre-wrap;">One</span></p></li><li dir="ltr" style="list-style-type:disc;font-size:11pt;font-family:Arial,sans-serif;" aria-level="1"><p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;" role="presentation"><a href="https://example.com/" style="text-decoration:none;"><span style="font-size:11pt;color:#1155cc;font-weight:400;text-decoration:underline;white-space:pre;white-space:pre-wrap;">Two</span></a></p></li></ul><ol style="margin-top:0;margin-bottom:0;padding-inline-start:48px;"><li dir="ltr" style="list-style-type:lower-alpha;font-size:11pt;" aria-level="1"><p dir="ltr" role="presentation"><span style="font-weight:400;">Alpha</span></p></li></ol><p dir="ltr"><span style="font-weight:400;"><img src="https://lh7-rt.googleusercontent.com/docsz/AD_4nX.png" width="100" height="40"></span></p></b><br class="Apple-interchange-newline">`;
const outlookWeb = `<div class="elementToProof" style="font-family: Aptos, Aptos_EmbeddedFont, Calibri, Helvetica, sans-serif; font-size: 12pt; color: rgb(0, 0, 0);">Hi team,</div><div class="elementToProof" style="font-family: Aptos; font-size: 12pt;"><br></div><div class="elementToProof" style="font-family: Aptos; font-size: 12pt;">Line with <b>bold</b> and <span style="text-decoration: underline;">underline</span>.</div><div id="Signature"><div style="font-family: Calibri;">Ann<br>Sales</div></div>`;
const outlookDesktop = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta name=Generator content="Microsoft Word 15 (filtered medium)"></head><body><div class=WordSection1><p class=MsoNormal>Hello<o:p></o:p></p><p class=MsoNormal><o:p>&nbsp;</o:p></p><p class=MsoNormal>Kind regards,<br>Ann<o:p></o:p></p></div></body></html>`;
const excel = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40"><head><meta name=ProgId content=Excel.Sheet><meta name=Generator content="Microsoft Excel 15"><style>td {padding:0px;mso-ignore:padding;} .xl65 {font-weight:700;}</style></head><body link="#0563C1" vlink="#954F72"><table border=0 cellpadding=0 cellspacing=0 width=128 style='border-collapse:collapse;width:96pt'><col width=64 span=2 style='width:48pt'><!--StartFragment--><tr height=20 style='height:15.0pt'><td height=20 class=xl65 width=64 style='height:15.0pt;width:48pt'>Team</td><td class=xl65 width=64 style='width:48pt'>April</td></tr><tr height=20 style='height:15.0pt'><td height=20 style='height:15.0pt'>Sales</td><td align=right>1200</td></tr><!--EndFragment--></table></body></html>`;
const sheets = `<meta charset="utf-8"><google-sheets-html-origin><style type="text/css"><!--td {border: 1px solid #cccccc;}br {mso-data-placement:same-cell;}--></style><table xmlns="http://www.w3.org/1999/xhtml" cellspacing="0" cellpadding="0" dir="ltr" border="1" style="table-layout:fixed;font-size:10pt;font-family:Arial;width:0px;border-collapse:collapse;border:none"><colgroup><col width="100"/><col width="100"/></colgroup><tbody><tr style="height:21px;"><td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;font-weight:bold;">Team</td><td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;font-weight:bold;">April</td></tr><tr style="height:21px;"><td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;">Sales</td><td style="overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;text-align:right;">1200</td></tr></tbody></table></google-sheets-html-origin>`;
const web = `<meta charset="utf-8"><h1 style="font-size: 2em; color: rgb(17, 17, 17);">Release notes</h1><p style="margin: 0px 0px 1em;">Version <code>2.1</code> adds <a href="/docs/install" class="link">install docs</a>, <a href="https://example.com/x" target="_self" title="X" onclick="steal()">a link</a> and <a href="javascript:alert(1)">bad</a>.</p><div class="note"><span>Nested <strong>strong <em>em</em></strong></span></div><pre><code>npm install\n  --save</code></pre><ul class="list"><li>Fast</li><li>Small<ul><li>Nested</li></ul></li></ul><img src="https://example.com/hero.png" alt="Hero"><blockquote class="quote"><p>Quoted</p>Loose text</blockquote><hr><p>Spaces&nbsp;&nbsp;kept and    collapsed</p><script>alert(1)</script><iframe src="https://evil.example"></iframe><form><input value="x"><button>Go</button></form>`;
const notes = `<meta charset="UTF-8"><style type="text/css">p.p1 {margin: 0.0px 0.0px 0.0px 0.0px}</style><p class="p1"><b>Groceries</b></p><ul class="ul1"><li class="li1">Milk</li><li class="li1">Eggs<span class="Apple-converted-space">&nbsp; </span>and bread</li></ul><p class="p1"><br></p><p class="p1">Done</p><br class="Apple-interchange-newline">`;
const slack = `<meta charset="utf-8"><span style="color: rgb(29, 28, 29); font-family: Slack-Lato; font-size: 15px;">Deploy at <b data-stringify-type="bold">5pm</b>, see <a target="_blank" class="c-link" data-stringify-link="https://status.example.com" href="https://status.example.com" rel="noopener noreferrer">status</a></span><pre class="c-mrkdwn__pre" data-stringify-type="pre">git push\ngit tag v1</pre>`;
const ownSent = `<p>Hello <strong>Kate</strong></p><p><span data-linked-attachment-card=""><a href="https://example.com/files/up1">report.pdf</a></span></p><section data-forwarded-message=""><strong>Forwarded message</strong><div>From: Ann</div><pre style="white-space:pre-wrap">Original text</pre></section>`;
const forged = `<p>Hi <span data-composer-asset="a1" data-composer-asset-intent="inline"></span><img data-stored-owner="usr_x" data-src="https://tracker.example/p.gif" src="cid:sig@x" alt="sig"></p>`;

const cases: [string, string, string?][] = [
  ["empty", ""],
  ["text", "hello"],
  ["signature opening", "<p></p><p>Best,<br>Ann</p>"],
  [
    "marks",
    `<p><b>b</b> <strong>s</strong> <i>i</i> <em>e</em> <u>u</u> <s>strike</s> <code>c</code> <span style="font-weight:bold">sb</span> <span style="text-decoration:underline">su</span> <b style="font-weight:normal">gdocs</b></p>`,
  ],
  ["nesting", "<p><strong><em><u>all</u></em></strong></p>"],
  [
    "mark order",
    "<p><u><em><strong>x</strong></em></u><em>y<strong>z</strong></em></p>",
  ],
  [
    "font-weight 400 clears",
    `<p><b>a<span style="font-weight:400">b</span>c</b><i>d<span style="font-style:normal">e</span></i></p>`,
  ],
  [
    "links",
    `<a href="https://example.com" title="t" class="x" target="_self">ex</a> <a href="javascript:alert(1)">bad</a> <a href="mailto:a@b.c">m</a> <a href="example.com">rel</a> <a>noh</a>`,
  ],
  ["link split by bold", `<p><a href="https://e.com">a<b>b</b>c</a></p>`],
  [
    "link label equals href",
    `<p><a href="https://e.com">https://e.com</a> and <a href="https://e.com"> https://e.com </a></p>`,
  ],
  [
    "two links e2e",
    `<p><a href="https://example.com/meeting">Join meeting</a></p><p>See also: <a href="https://example.com/contact">https://example.com/contact</a></p>`,
  ],
  [
    "href spellings",
    `<p><a href=" javascript:alert(1)">a</a><a href="JaVaScRiPt:x">b</a><a href="java&#x09;script:x">c</a><a href="data:text/html,x">d</a><a href="vbscript:x">e</a><a href="cid:part1">f</a><a href="tel:+1">g</a><a href="/rel">h</a><a href="localhost:3000">i</a><a href="file:///etc/passwd">j</a><a href="#top">k</a><a href="ftp://h/x">l</a></p>`,
  ],
  [
    "lists",
    `<ul><li>one</li><li><p>two</p><ul><li>nested</li></ul></li></ul><ol start="3" type="a"><li>x</li></ol><ol style="list-style-type:upper-roman"><li>r</li></ol>`,
  ],
  [
    "ol attrs",
    `<ol start="1" type="1"><li>a</li></ol><ol type="i"><li>b</li></ol><ol><li style="list-style-type:lower-alpha">c</li></ol><ol start="0"><li>d</li></ol>`,
  ],
  ["empty li", "<ul><li></li></ul>"],
  [
    "list with blocks",
    "<ul><li><p>a</p><p>b</p><blockquote>q</blockquote></li></ul>",
  ],
  ["list direct nested", "<ul><li>a</li><ul><li>b</li></ul><li>c</li></ul>"],
  ["loose li", "<li>one</li><li>two</li>"],
  [
    "blockquote",
    "<blockquote>bare text</blockquote><blockquote><p>q</p><blockquote><p>nested</p></blockquote></blockquote>",
  ],
  [
    "unsupported blocks",
    "<h1>Title</h1><h3>Sub</h3><hr><pre>code\n  block</pre><div>div text</div><div><div>nested div</div></div>",
  ],
  [
    "inline and blocks mixed",
    "text <b>bold</b><div>block</div>after <i>it</i><p>para</p>tail",
  ],
  [
    "whitespace",
    "<p>  a   b  </p><p>a&nbsp;&nbsp;b</p><p>line1\nline2</p><p>tab\there</p>",
  ],
  ["whitespace around inline", "<p> <b> a </b> <i> b </i> </p><p>x <br> y</p>"],
  [
    "whitespace between blocks",
    "<div>\n  <p>a</p>\n  <p>b</p>\n</div>\n<ul>\n <li>c</li>\n</ul>",
  ],
  ["br", "<p>a<br>b<br></p><p><br></p><p>x<br><br></p>"],
  ["br top level", "<p>a</p><br><p>b</p>"],
  ["text and br at top", "a<br>b"],
  ["escapes", "<p>&lt;tag&gt; &amp; \"quote\" 'apos' &copy; \u00A0</p>"],
  [
    "table",
    `<table><tr><th>H</th><th>I</th></tr><tr><td>a</td><td colspan="2" style="text-align:right">b</td></tr><tr><td></td><td width="100">w</td></tr></table>`,
  ],
  [
    "thead",
    `<table><thead><tr><th>h</th></tr></thead><tbody><tr><td><b>x</b><br>y</td></tr></tbody></table>`,
  ],
  [
    "table colwidth",
    `<table><tr><td colwidth="100">a</td><td colwidth="30">b</td></tr></table>`,
  ],
  [
    "table align attr",
    `<table><tr><td align="center">a</td><td rowspan="2" align="left">b</td><td style="text-align:justify">c</td></tr></table>`,
  ],
  [
    "table with link",
    `<p>x</p><table><tr><td>a</td><td><a href="https://e.com">L</a></td></tr><tr><td>c</td><td>d</td></tr></table>`,
  ],
  [
    "table e2e",
    `<table><tr><td>Team</td><td>April</td></tr><tr><td>Sales</td><td>1200</td></tr></table>`,
  ],
  [
    "table multi paragraph cell",
    `<table><tr><td><p>a</p><p>b</p></td><td><ul><li>c</li></ul></td></tr></table>`,
  ],
  [
    "assets",
    `<p>see <span data-composer-asset="a1" data-composer-asset-intent="inline"></span> and <span data-composer-asset="a2"></span></p>`,
  ],
  [
    "asset at top level",
    `<span data-composer-asset="a1" data-composer-asset-intent="inline"></span>`,
  ],
  [
    "asset variants",
    `<p>A<span data-composer-asset="a1" data-composer-asset-intent="inline"></span>B<span data-composer-asset="a2" data-composer-asset-intent="attachment"></span>C<span data-composer-asset="a3" data-composer-asset-intent="attachment"></span>D<span data-composer-asset="y" data-composer-asset-intent="inline"></span>E<span data-composer-asset="big" data-composer-asset-intent="inline"></span>F<span data-composer-asset="pending" data-composer-asset-intent="attachment"></span>G<span data-composer-asset="gone" data-composer-asset-intent="inline"></span>H</p>`,
  ],
  [
    "stored image",
    `<p></p><p>Ann <img data-stored-owner="usr_1" data-src="/api/x" src="cid:sig1@x" alt="logo"></p>`,
  ],
  [
    "stored image data-cid",
    `<p>Hi <img data-cid="sig2@x" alt="a &quot;b&quot;" title="ignored" data-stored-owner="usr_2"></p>`,
  ],
  [
    "stored image old form",
    `<p>Hi</p><p><img src="cid:LOGO" data-stored-owner="USER"></p>`,
  ],
  ["plain img", `<p>a <img src="https://e.com/x.png" alt="x"> b</p>`],
  [
    "linked placeholder (from a bodyHtml)",
    `<p>x <span data-linked-attachment="up1" data-linked-attachment-filename="f.pdf">f.pdf</span></p>`,
  ],
  [
    "forwarded section",
    `<p>note</p><section data-forwarded-message><strong>Forwarded message</strong><div>From: a</div><pre style="white-space:pre-wrap">hi</pre></section>`,
  ],
  [
    "Word",
    `<p class=MsoNormal><b><span style='font-size:12pt;font-family:"Calibri"'>Bold<o:p></o:p></span></b></p><p class=MsoListParagraph style='mso-list:l0 level1 lfo1'><span style='mso-list:Ignore'>·<span>&nbsp;&nbsp;</span></span>Item</p>`,
  ],
  [
    "Google Docs",
    `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span style="font-weight:700;font-style:italic">bi</span><span style="text-decoration:underline">u</span></p><ul><li dir="ltr" style="list-style-type:disc"><p dir="ltr"><span>it</span></p></li></ul></b>`,
  ],
  [
    "script",
    `<p>a<script>alert(1)</script><style>p{}</style><img src=x onerror=alert(1)>b</p>`,
  ],
  ["rtl", `<p dir="rtl">שלום</p>`],
  ["markdown-looking text", "**bold** _it_ - item"],
  [
    "atoms inside marks",
    `<p><strong>a<span data-composer-asset="x" data-composer-asset-intent="inline"></span>b</strong> <a href="https://e.com">l<span data-composer-asset="y" data-composer-asset-intent="inline"></span></a></p>`,
  ],
  [
    "atom only in link",
    `<p><a href="https://e.com"><span data-composer-asset="a3" data-composer-asset-intent="attachment"></span></a>x</p>`,
  ],
  ["list last", "<p>a</p><ul><li><p>one</p></li></ul>"],
  ["list plain", "<ul><li><p>one</p></li><li><p>two</p></li></ul><p>after</p>"],
  ["blockquote plain", "<p>a</p><blockquote><p>q</p></blockquote>"],
  [
    "links plain",
    `<p><a href="https://e.com">site</a> and <a href="https://e.com">https://e.com</a> a<a href="https://e.com">b</a></p>`,
  ],
  ["emoji", "<p>👍🏽 👨‍👩‍👧 🇫🇷 e\u0301</p>"],
  [
    "comments and templates",
    "<p>a<!-- c -->b<template><p>t</p></template></p><!--StartFragment--><p>c</p>",
  ],
  ["inline style pre", `<div style="white-space: pre-wrap">a\n  b</div>`],
  ["nested formatting across blocks", "<b><p>a</p><p>b</p></b>"],
  ["empty blockquote", "<blockquote></blockquote>"],
  [
    "empty table cell whitespace",
    "<table><tr><td> </td><td>&nbsp;</td></tr></table>",
  ],
  ["paste: Word (synthesized)", word, "paste"],
  ["paste: Google Docs (synthesized)", gdocs, "paste"],
  ["paste: Outlook web (synthesized)", outlookWeb, "paste"],
  ["paste: Outlook desktop (synthesized)", outlookDesktop, "paste"],
  ["paste: Excel (synthesized)", excel, "paste"],
  ["paste: Google Sheets (synthesized)", sheets, "paste"],
  ["paste: web page (synthesized)", web, "paste"],
  ["paste: Apple Notes (synthesized)", notes, "paste"],
  ["paste: Slack (synthesized)", slack, "paste"],
  ["paste: our Sent message", ownSent, "paste"],
  ["paste: forged atoms", forged, "paste"],
];

await Bun.write(
  new URL("cases.json", import.meta.url),
  `${JSON.stringify(cases, null, 1)}\n`
);
