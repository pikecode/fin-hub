from pathlib import Path
from test_attachments import create_expense
from test_office_preview import document
from app.core.config import settings
from app.core.security import create_session_token, hash_password
from app.models import User, Attachment


def test_preview_auth_scope_and_file_format(client, anonymous_client, session, tmp_path, monkeypatch):
    monkeypatch.setattr(settings,'file_storage_root',str(tmp_path))
    _,item_id=create_expense(client)
    content=document('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>内部凭证</w:t></w:r></w:p></w:document>')
    response=client.post(f'/api/attachments?resource_type=expense_item&resource_id={item_id}',files={'file':('voucher.docx',content,'application/vnd.openxmlformats-officedocument.wordprocessingml.document')})
    assert response.status_code==201,response.text
    aid=response.json()['data']['id'];url=f'/api/attachments/{aid}/preview'
    preview=client.get(url)
    assert preview.status_code==200 and preview.json()['data']['paragraphs']==['内部凭证']
    assert anonymous_client.get(url).status_code in [401,403]
    outsider=User(display_name='无门店权限测试',username='outside-preview',password_hash=hash_password('test-password'),role='finance',status='active')
    session.add(outsider);session.commit()
    anonymous_client.cookies.set('fin_hub_session',create_session_token(outsider.id))
    denied=anonymous_client.get(url)
    assert denied.status_code==403 and '内部凭证' not in denied.text
    text=client.post(f'/api/attachments?resource_type=expense_item&resource_id={item_id}',files={'file':('voucher.xls',b'legacy-format','application/vnd.ms-excel')}).json()['data']
    assert client.get(f"/api/attachments/{text['id']}/preview").status_code==415
    attachment=session.get(Attachment,aid)
    outside=tmp_path/'private.docx';outside.write_bytes(content)
    attachment.file_path='../private.docx';session.commit()
    assert client.get(url).status_code==404
