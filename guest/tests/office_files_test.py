"""The two functions for documents and tables. Run inside the machine, in an empty folder: python3 office_files_test.py"""
from pathlib import Path
import zipfile, sys
from office_files import write_document, write_table
from openpyxl import load_workbook
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH

sys.path.insert(0, str(Path(__file__).resolve().parent))
import zh_office_files as zh

write_document('Notice.docx', 'New Year holiday', ['Dear colleagues,', 'The office closes January 1–3, 2027 and reopens on January 4.', '# Before you leave', 'Close all doors and windows and turn off the power.\nCall the duty officer in an emergency.', [['Date', 'On duty', 'Phone'], ['Jan 1', 'Ada', '61230001'], ['Jan 2', 'Ben', '61230002']], 'Thank you.'], sign=['Administration', 'December 25, 2026'])
write_table('Supplies.xlsx', ['Item', 'Quantity', 'Unit price', 'Amount', 'Notes A & B'], [['Paper', 12, 23.5, '=B{r}*C{r}', 'A4 <white>'], ['Pens', 40, 2.8, '=B{r}*C{r}', '=IF(B3>30,"Enough & spare","Low")'], ['Total', '=SUM(B2:B3)', '', '=SUM(D2:D3)', 'This note should wrap onto several lines. Make sure the last sentence fits and nothing spills into the next cell.']], sheet='Supplies')
write_table('Supplies.xlsx', ['Month', 'Total'], [['January', '=Supplies!D4'], ['February', 5]], sheet='Summary', add=True)
got, asked = load_workbook('Supplies.xlsx', data_only=True), load_workbook('Supplies.xlsx')
s = got['Supplies']
assert [round(s[c].value, 2) for c in ('D2', 'D3', 'D4', 'B4')] == [282, 112, 394, 52] and s['E3'].value == 'Enough & spare' and round(got['Summary']['B2'].value, 2) == 394, [c.value for r in s for c in r]
assert asked['Supplies']['D2'].value == '=B2*C2' and asked['Summary']['B2'].value == '=Supplies!D4'
x = zipfile.ZipFile('Notice.docx').read('word/styles.xml').decode()
assert 'Theme=' not in x and zh.BODY_FONT in x and 'eastAsia="zh-CN"' in x
try:
    write_table('Invalid.xlsx', ['a'], [['=1/0']])
    sys.exit('an error in a formula was not reported')
except SystemExit as e:
    assert 'A2 #DIV/0!' in str(e), e
write_table('Empty.xlsx', ['a', 'b'], [])
write_document('Short.docx', '', 'One paragraph.')
write_document('Units.docx', '', [[['Quantity'], [zh.QUANTITY]]])
cell = Document('Units.docx').tables[0].cell(1, 0)
assert cell.paragraphs[0].alignment == WD_ALIGN_PARAGRAPH.RIGHT
write_table('Totals.xlsx', ['Item'], [[label] for label in zh.TOTALS])
assert all(row[0].font.bold for row in load_workbook('Totals.xlsx').active.iter_rows(min_row=2))
print('office files: all good')
