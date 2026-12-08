"""Parse the TATA IPL 2027 Retained Player List PDF into seed/ipl2027_retained_players.json.
Usage: python3 scripts/parse_retained_pdf.py <retained.pdf>   (requires pdftotext)
Each page-block has 5 team columns; top block = CSK DC GT KKR LSG, bottom = MI PBKS RR RCB SRH
(team logos in the PDF). Column team identity is cross-checked against the PDF's own
'No of Players' / 'Total money spent' rows, so a misread fails loudly.
"""
import re, json, subprocess, sys

pdf = sys.argv[1]
txt = subprocess.check_output(['pdftotext', '-layout', pdf, '-']).decode()
lines = txt.splitlines()
BLOCK_TEAMS = [['CSK', 'DC', 'GT', 'KKR', 'LSG'], ['MI', 'PBKS', 'RR', 'RCB', 'SRH']]
# Each block: player rows start after the 'Player  Salary' header and end before 'No of Players'.
blocks = []
cur = None
for ln in lines:
    if re.search(r'\bPlayer\s+Salary\b', ln):
        cur = {'rows': [], 'summary': {}, 'header': ln}; blocks.append(cur); continue
    if cur is None: continue
    if 'No of Players' in ln or 'No of Overseas' in ln or 'Total money' in ln or 'Retention Deduction' in ln or 'Salary cap available' in ln:
        label = re.sub(r'[\d\s]+$', '', re.split(r'\s{2,}', ln.strip())[0]).strip()
        cur['summary'].setdefault('rows', []).append(ln)
    elif ln.strip() and not ln.strip().startswith('* = Overseas'):
        cur['rows'].append(ln)

out = []; problems = []
def cells(ln):
    # Split on 2+ spaces. Player cells look like "* Name (T)" then a numeric salary.
    return [c for c in re.split(r'\s{2,}', ln.strip()) if c]

def chunks(ln):
    # word-groups separated by single spaces, with their start column
    return [(m.start(), m.group(0)) for m in re.finditer(r'\S+(?: \S+)*', ln)]

for bi, b in enumerate(blocks):
    teams = BLOCK_TEAMS[bi]
    # column start = position of each 'Player' header; a chunk belongs to the last column that starts before it
    hdr = b['header']
    starts = [m.start() for m in re.finditer(r'Player', hdr)]
    assert len(starts) == 5, f'block {bi}: expected 5 player columns, found {len(starts)}'
    cols = {t: [] for t in teams}
    for ln in b['rows']:
        cells_by_col = {k: [] for k in range(5)}
        for pos, tok in chunks(ln):
            k = max([0] + [i for i, s in enumerate(starts) if pos >= s - 10])
            cells_by_col[k].append(tok)
        for k in range(5):
            cs = cells_by_col[k]
            if not cs: continue
            if len(cs) == 2 and re.fullmatch(r'\d+', cs[1]):
                cols[teams[k]].append((cs[0], int(cs[1])))
            else:
                problems.append(f'bad cell col {teams[k]}: {cs} :: {ln.strip()}')
    # Cross-check against summary rows
    summ = {}
    for row in b['summary'].get('rows', []):
        # labels contain no digits; every integer on the line is one team's value, left to right
        label = re.sub(r'\s+', ' ', re.sub(r'\d+', '', row)).strip()
        label = re.sub(r'\s*\*.*$', '', label)
        nums = [int(x) for x in re.findall(r'\d+', row)]
        summ.setdefault(label, nums)
    for t in teams:
        players = cols[t]
        pn = [n for (n, s) in players]
        os_count = sum(1 for n in pn if n.startswith('*'))
        total = sum(s for (n, s) in players)
        for n, s in players:
            clean = re.sub(r'^\*\s*', '', n)
            traded = bool(re.search(r'\(T\)$', clean))
            clean = re.sub(r'\s*\(T\)$', '', clean).strip()
            out.append({
                'fullName': clean,
                'franchise': t,
                'retentionLakh': s,
                'currency': 'INR lakh',
                'overseas': n.startswith('*'),
                'marker': '(T)' if traded else None,
                'traded': None,
                'retained': True,
                'sourceBlock': bi, 'sourceColumn': teams.index(t),
            })
        out_pn = len(players)
        # match the PDF summary row for this column
        sp = [v for k, v in summ.items() if k.startswith('No of Players')]
        so = [v for k, v in summ.items() if k.startswith('No of Overseas')]
        st = [v for k, v in summ.items() if k.startswith('Total money')]
        idx = teams.index(t)
        if sp and sp[0][idx] != out_pn: problems.append(f'{t}: count {out_pn} != PDF {sp[0][idx]}')
        if so and so[0][idx] != os_count: problems.append(f'{t}: overseas {os_count} != PDF {so[0][idx]}')
        if st and st[0][idx] != total: problems.append(f'{t}: total {total} != PDF {st[0][idx]}')

# assign stable IDs in source order (team order as listed in the PDF)
for i, p in enumerate(out, 1):
    p['retainedId'] = f'R{i:03d}'
print('retained parsed:', len(out))
print('problems:', len(problems))
for pr in problems: print('  -', pr)
if problems:
    sys.exit(1)
json.dump({
    'status': 'OK',
    'source': 'TATA IPL 2027 - Retained Player List (official PDF supplied by user)',
    'notes': [
        'Amounts are historical retention salaries in INR lakh. They are NOT deducted again from purses.',
        'The PDF marks some players with (T). The PDF has no legend for this marker, so traded is left null rather than assumed.',
        'Names are kept as printed, with the * overseas marker and (T) marker removed into separate fields.',
    ],
    'players': out,
}, open('seed/ipl2027_retained_players.json', 'w'), indent=1, ensure_ascii=False)
print('written seed/ipl2027_retained_players.json')
