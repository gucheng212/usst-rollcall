"""Offline search index, bounded extraction from locally archived documents."""
import sys, zipfile, re
from pathlib import Path
from xml.etree import ElementTree
p=Path(sys.argv[1])
text=[]
def parts():
    if p.suffix.lower()=='.pdf':
        import pypdfium2 as pdfium
        with pdfium.PdfDocument(str(p)) as doc:
            for i in range(min(len(doc),800)):
                page=doc[i]
                yield page.get_textpage().get_text_bounded()
                page.close()
    elif p.suffix.lower() in ('.txt','.csv','.md'):
        with p.open('rb') as fp:
            raw=fp.read(1200000)
        try: yield raw.decode('utf8')
        except UnicodeError: yield raw.decode('gb18030','replace')
    else:
        with zipfile.ZipFile(p) as z:
            size=0
            for f in z.infolist():
                if re.fullmatch(r'word/document.xml|ppt/slides/slide\d+.xml|xl/sharedStrings.xml',f.filename):
                    size+=f.file_size
                    if size>40000000: break
                    tree=ElementTree.fromstring(z.read(f))
                    yield ''.join(n.text or '' for n in tree.iter() if n.tag.endswith('}t'))
total=0
for part in parts():
    total+=len(part)
    text.append(part)
    if total>=1000000: break
print(' '.join(' '.join(text).split())[:1000000])
