import re,json,sys,subprocess
pdf=sys.argv[1]
txt=subprocess.check_output(['pdftotext','-layout',pdf,'-']).decode()
C='India|New Zealand|Australia|Sri Lanka|West Indies|England|South Africa|Afghanistan|Zimbabwe|USA'
R=re.compile(r'^\s*(\d+)\s+(\d+)\s+([A-Z]+\d)\s+(.+?)\s+('+C+r')\s+(?:([A-Za-z]+)\s+)?(\d{2}/\d{2}/\d{4})\s+(\d+)\s+(BATTER|ALL-ROUNDER|WICKETKEEPER|BOWLER)\s+(RHB|LHB)(.*?)\s+(Capped|Uncapped|Associate)\s+(\d+)\s+(.+?)\s*$')
TEAMS={'CSK','DC','GT','KKR','LSG','MI','PBKS','RCB','RR','SRH'}
out=[];bad=[]
for line in txt.splitlines():
    if not re.match(r'^\s*\d+\s+\d+\s+[A-Z]+\d\s',line): continue
    m=R.match(line)
    if not m: bad.append(line);continue
    sr,setno,setc,name,country,state,dob,age,role,bat,mid,status,res,sur=m.groups()
    toks=mid.split();bowl=[]
    while toks and not toks[0].isdigit() and not (toks[0] in TEAMS):
        bowl.append(toks.pop(0))
    team=None;nums=[int(t) for t in toks if t.isdigit()]
    for t in toks:
        if t in TEAMS: team=t
    ipl=None;caps=nums
    if team: ipl=nums[-1] if nums else None; caps=nums[:-1]
    d={'playerId':int(sr),'listSrNo':int(sr),'fullName':' '.join(name.split()),'surname':sur,'country':country,'stateAssociation':state,'dob':dob,'age':int(age),'role':role,'battingHand':bat,'bowlingStyle':' '.join(bowl) or None,'ipl2026Team':team,'ipl2026Appearances':ipl,'cappedStatus':status,'reservePriceLakh':int(res),'auctionSet':setc,'setNo':int(setno),'overseas':country!='India','photoUrl':None,'photoStatus':'unverified-placeholder'}
    if len(caps)==3 and not (team is None and len(nums)==4):
        d.update(testCaps=caps[0],odiCaps=caps[1],t20Caps=caps[2],capsAmbiguous=False)
    elif team is None and len(nums)==4:
        d.update(testCaps=nums[0],odiCaps=nums[1],t20Caps=nums[2],iplAppearances=nums[3],capsAmbiguous=False)
    else:
        d.update(testCaps=None,odiCaps=None,t20Caps=None,capsRaw=caps,capsAmbiguous=bool(caps))
    out.append(d)
ids=[p['playerId'] for p in out]
print('parsed',len(out),'bad',len(bad),'missing ids',sorted(set(range(1,283))-set(ids)))
for b in bad: print('BAD',b)
dup=[p['fullName'] for p in out if sum(q['fullName']==p['fullName'] for q in out)>1]
print('duplicate names',dup)
json.dump(out,open('seed/ipl2027_players.json','w'),indent=1,ensure_ascii=False)
