from io import BytesIO
from zipfile import ZipFile
import pytest
from fastapi import HTTPException
from openpyxl import Workbook
from app.modules.attachments.preview import office_preview


def document(text):
    output=BytesIO()
    with ZipFile(output,'w') as archive:
        archive.writestr('word/document.xml',text)
    return output.getvalue()


def test_docx_returns_plain_text_not_executable_html():
    data=document('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>&lt;script&gt;test&lt;/script&gt;</w:t></w:r></w:p></w:document>')
    assert office_preview(data,'receipt.docx')['paragraphs']==['<script>test</script>']


def test_xlsx_returns_multiple_sheets_and_explicit_truncation():
    book=Workbook();book.active['A1']='凭证';book.active['B1']=123
    book.create_sheet('明细')['A1']='x'*3000
    output=BytesIO();book.save(output)
    result=office_preview(output.getvalue(),'receipt.xlsx')
    assert result['sheets'][0]['rows'][0]==['凭证','123']
    assert len(result['sheets'][1]['rows'][0][0])==2000 and result['truncated']


@pytest.mark.parametrize('content,name,status',[(b'bad','a.docx',422),(b'bad','a.xls',415),(b'x'*(20*1024*1024+1),'a.xlsx',413)])
def test_bad_format_and_size_are_rejected(content,name,status):
    with pytest.raises(HTTPException) as error:office_preview(content,name)
    assert error.value.status_code==status


def test_xml_entities_are_not_accepted():
    with pytest.raises(HTTPException):
        office_preview(document('<!DOCTYPE x [<!ENTITY x "bad">]><x>&x;</x>'),'a.docx')
