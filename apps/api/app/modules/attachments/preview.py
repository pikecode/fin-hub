"""Bounded, local Office content preview. Never execute macros or follow links."""
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile, BadZipFile
from xml.etree import ElementTree as ET
from fastapi import HTTPException

MAX_FILE = 20 * 1024 * 1024
MAX_EXPANDED = 30 * 1024 * 1024


def office_preview(content: bytes, filename: str):
    extension = Path(filename).suffix.lower()
    if extension not in {".xlsx", ".docx"}:
        raise HTTPException(415, "当前支持DOCX/XLSX内容预览；旧版DOC/XLS请下载或使用小程序原生查看")
    if len(content) > MAX_FILE:
        raise HTTPException(413, "文件超过20MB，请下载原文件查看")
    try:
        with ZipFile(BytesIO(content)) as archive:
            infos = archive.infolist()
            if len(infos) > 5000 or sum(i.file_size for i in infos) > MAX_EXPANDED:
                raise HTTPException(413, "文档解压体积过大，请下载原文件查看")
            if any(i.flag_bits & 1 for i in infos):
                raise HTTPException(422, "加密文档无法预览，请下载原文件查看")
            if extension == ".docx":
                raw = archive.read("word/document.xml")
                if b"<!DOCTYPE" in raw.upper() or b"<!ENTITY" in raw.upper():
                    raise HTTPException(422, "文档包含不支持的XML声明")
                root = ET.fromstring(raw)
                ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
                paragraphs = ["".join(t.text or "" for t in p.findall(".//w:t", ns)) for p in root.findall(".//w:p", ns)]
                paragraphs = [p for p in paragraphs if p]
                total = len(paragraphs)
                return {"kind": "document", "paragraphs": [p[:10000] for p in paragraphs[:500]],
                    "truncated": total > 500 or any(len(p) > 10000 for p in paragraphs[:500])}
        from openpyxl import load_workbook
        book = load_workbook(BytesIO(content), read_only=True, data_only=True, keep_links=False)
        try:
            sheets = []; truncated = len(book.worksheets) > 10
            for sheet in book.worksheets[:10]:
                rows = []
                budget = 20000
                for row in sheet.iter_rows(max_row=min(sheet.max_row or 500, 500), max_col=min(sheet.max_column or 50, 50), values_only=True):
                    values = []
                    for value in row:
                        text = str(value) if value is not None else ""
                        limit = min(2000, budget)
                        truncated |= len(text) > limit
                        text = text[:limit]; budget -= len(text); values.append(text)
                    rows.append(values)
                    if not budget:
                        truncated = True
                        break
                truncated |= (sheet.max_row or 0) > 500 or (sheet.max_column or 0) > 50
                sheets.append({"name": sheet.title, "rows": rows})
            return {"kind": "spreadsheet", "sheets": sheets, "truncated": truncated}
        finally:
            book.close()
    except HTTPException:
        raise
    except (BadZipFile, KeyError, ET.ParseError, ValueError, OSError, RuntimeError) as exc:
        raise HTTPException(422, "文档损坏、加密或格式不受支持，请下载原文件查看") from exc
