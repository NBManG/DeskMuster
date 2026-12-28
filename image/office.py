"""LibreOffice settings for a computer that is used by a person and an AI in turn: no first-run pages, no tips,
no silent rewriting of typed text, Office formats by default. Without this, typed data would not stay as typed."""
from pathlib import Path
import sys
from xml.sax.saxutils import escape

C, W, S = 'org.openoffice.Office.Common', 'org.openoffice.Office.Writer', 'org.openoffice.Setup'
OFF = {
    f'{C}/Misc': 'FirstRun ShowTipOfTheDay ShowDonation CrashReport',
    f'{C}/Save/Document': 'WarnAlienFormat CreateBackup',
    # After a power cut the next start would first ask what to restore. Saving itself is not touched.
    'org.openoffice.Office.Recovery/RecoveryInfo': 'Enabled',
    'org.openoffice.Office.Recovery/AutoSave': 'Enabled',
    f'{C}/AutoCorrect': 'UseReplacementTable TwoCapitalsAtStart CapitalAtStartSentence SetInetAttribute SetDOIAttribute '
                        'ChangeOrdinalNumber ChangeDash AddNonBreakingSpace TransliterateRTL ChangeAngleQuotes '
                        'EsperantoHats CorrectAccidentalCapsLock ReplaceSingleQuote ReplaceDoubleQuote',
    'org.openoffice.Office.Calc/Input': 'AutoInput ReplaceCellsWarning WarnActiveSheet',
    'org.openoffice.Office.UI.Infobar/Enabled': 'Donate GetInvolved WhatsNew WarnGenericVCL HyphenationMissing AutoCorrLeadTrail',
    'org.openoffice.Office.Linguistic/SpellChecking': 'IsSpellAuto',
    f'{W}/AutoFunction/Format/ByInput': 'ChangeDash ChangeToTable DelSpacesAtStartEnd DelSpacesBetween',
    f'{W}/AutoFunction/Completion': 'Enable CollectWords',
    f'{S}/Product': 'WhatsNew WhatsNewDialog',
}
SET = [
    (f'{S}/Office', 'ooSetupInstCompleted', 'true'),
    (f'{S}/L10N', 'ooSetupSystemLocale', 'zh-CN'),
    ('org.openoffice.Office.Linguistic/General', 'DefaultLocale_CJK', 'zh-CN'),
    (f"{S}/Office/Factories/org.openoffice.Setup:Factory['com.sun.star.sheet.SpreadsheetDocument']",
     'ooSetupFactoryDefaultFilter', 'Calc MS Excel 2007 XML'),
    (f"{S}/Office/Factories/org.openoffice.Setup:Factory['com.sun.star.text.TextDocument']",
     'ooSetupFactoryDefaultFilter', 'MS Word 2007 XML'),
    ('org.openoffice.Office.Calc/Dialogs/CSVExport', 'CharSet', '76'),  # UTF-8
    ('org.openoffice.Office.Calc/Dialogs/CSVExport', 'FieldSeparator', ','),
    ('org.openoffice.Office.Calc/Dialogs/CSVExport', 'TextSeparator', '"'),
    (f'{C}/Misc', 'SymbolStyle', 'colibre'),
]
rows = [(p, n, 'false') for p, names in OFF.items() for n in names.split()] + SET
out = Path(sys.argv[1])
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text('<?xml version="1.0" encoding="UTF-8"?>\n<oor:items xmlns:oor="http://openoffice.org/2001/registry" '
               'xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n'
               + ''.join(f'<item oor:path="/{escape(p, {chr(34): "&quot;", chr(39): "&apos;"})}"><prop oor:name="{n}" oor:op="fuse"><value>{escape(v)}'
                         f'</value></prop></item>\n' for p, n, v in rows) + '</oor:items>\n', encoding='utf-8')
