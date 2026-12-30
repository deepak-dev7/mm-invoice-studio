const tamil:Record<string,string> = {
  'எவ்வளவு':'how much','ஆக்கு':'','வை':'','இந்த':'this','செய்':'','எண்':'number','வாடிக்கையாளர்':'customer','க்கு':'',
  'இன்வாய்ஸை':'invoice','இன்வாய்சை':'invoice','கிரியேட்':'create','அம்பது':'fifty','இருநூத்தி':'two hundred',
  'புதிய':'new','புது':'new','இன்வாய்ஸ்':'invoice','விலைப்பட்டியல்':'invoice','உருவாக்கு':'create','சேர்':'add',
  'ரூபாய்க்கு':'rupees','ரூபாய்':'rupees','சதவீதம்':'percent','இன்று':'today','இன்னைக்கு':'today','நேற்று':'yesterday',
  'பணம்':'payment','பண்ணு':'','பண்ணுங்க':'','பண்ணாங்க':'paid','வரைவு':'draft','சேமி':'save','காட்டு':'show','திற':'open','ரத்து':'cancel','நிலுவை':'outstanding',
  'கம்பெனி':'company','ஸ்டீல்':'steel','ராட்ஸ்':'rods','ராடு':'rod','ஜிஎஸ்டி':'gst','ஒரு':'one','ஒன்று':'one',
  'இரண்டு':'two','மூன்று':'three','நான்கு':'four','ஐந்து':'five','ஆறு':'six','ஏழு':'seven','எட்டு':'eight','ஒன்பது':'nine',
  'பீஸ்':'piece','கிலோ':'kg','விகிதம்':'rate','விலை':'rate','வெளியிடு':'issue','மொத்தம்':'total','பதினொன்று':'eleven','பதின்மூன்று':'thirteen','பதினான்கு':'fourteen','பதினைந்து':'fifteen','பதினாறு':'sixteen','பதினேழு':'seventeen','பத்தொன்பது':'nineteen','பத்து':'ten','பதினெட்டு':'eighteen','பன்னிரண்டு':'twelve','இருபது':'twenty','ஐம்பது':'fifty','எழுபது':'seventy',
  'முப்பது':'thirty','நாற்பது':'forty','அறுபது':'sixty','எண்பது':'eighty','தொண்ணூறு':'ninety',
  'நூறு':'hundred','இருநூறு':'two hundred','இருநூற்றி':'two hundred','ஆயிரம்':'thousand','லட்சம்':'lakh','கோடி':'crore',
  'மற்றும்':'and','ஒவ்வொன்றும்':'each','எண்ணிக்கை':'quantity','மாற்று':'change','நீக்கு':'remove',
  'தள்ளுபடி':'discount','அச்சிடு':'print','மீண்டும்':'repeat',
  'pudhu':'new','puthu':'new','rooba':'rupees','rubai':'rupees','rupai':'rupees','inniku':'today','ainpathu':'fifty',
  'aayiram':'thousand','latcham':'lakh','kodi':'crore','kaatu':'show','thira':'open'
}
const units = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ')
const numbers:Record<string,number> = Object.fromEntries(units.map((word,index)=>[word,index]))
Object.assign(numbers,{twenty:20,thirty:30,forty:40,fifty:50,sixty:60,seventy:70,eighty:80,ninety:90})
const scale:Record<string,number> = {thousand:1000,lakh:100000,lakhs:100000,crore:10000000,crores:10000000}
export function normalize(input:string){
  return input.normalize('NFKC').toLowerCase().replace(/[௦-௯]/g,c=>String(c.charCodeAt(0)-0xbe6))
    .replace(/([0-9]),(?=[0-9])/g,'$1').replace(/([a-z])க்கு(?=\s|$|[.,!?])/gu,'$1 ').replace(/([a-z])(?=\p{Script=Tamil})/gu,'$1 ')
    .replace(/₹/g,' rupees ').replace(/%/g,' percent ').replace(/[^\p{L}\p{M}\d.\s-]/gu,' ')
    .replace(/\.(?!\d)/g,' ').replace(/(?<=[a-z])-(?=[a-z])/g,' ')
    .split(/\s+/).map(token=>Object.hasOwn(tamil,token)?tamil[token]:token).join(' ')
    .replace(/\b(?:pannu|pannunga|panunga|ku)\b/g,' ').replace(/\s+/g,' ').trim()
}
export function quantities(input:string){
  const tokens=input.split(' ')
  const result:{value:string;start:number;end:number}[]=[]
  const numeric=(w:string)=>/^\d+(?:\.\d+)?$/.test(w)
  for(let i=0;i<tokens.length;i++){
    const start=i
    let group=0,total=0,seen=false,last=-1
    for(;i<tokens.length;i++){
      const w=tokens[i], n=Object.hasOwn(numbers,w)?numbers[w]:undefined
      if(numeric(w)||n!==undefined){
        const value=n??Number(w)
        if(last>=0&&!(last>=20&&last%10===0&&value>0&&value<10))break
        group+=value;last=value;seen=true
      }else if(w==='hundred'){
        group=(group||1)*100;last=-1;seen=true
      }else if(Object.hasOwn(scale,w)){
        total+=(group||1)*scale[w];group=0;last=-1;seen=true
      }else if(!(w==='and'&&seen&&last===-1&&Object.hasOwn(numbers,tokens[i+1])))break
    }
    if(seen){result.push({value:String(total+group),start,end:i});i--}
  }
  return result
}
function distance(a:string,b:string){
  let row=Array.from({length:b.length+1},(_,i)=>i)
  for(let i=0;i<a.length;i++){
    const next=[i+1]
    for(let j=0;j<b.length;j++)next.push(Math.min(next[j]+1,row[j+1]+1,row[j]+Number(a[i]!==b[j])))
    row=next
  }
  return row[b.length]
}
const nameKey=(s:string)=>normalize(s).replace(/\brods\b/g,'rod').replace(/\bcompany\b/g,'').replace(/\s+/g,' ').trim()
export function matches<T extends {name:string}>(name:string,rows:T[]){
  const query=nameKey(name)
  if(!query)return []
  const ranked=rows.map(row=>{
    const key=nameKey(row.name)
    const score=query===key?1:query.length>=3&&key.startsWith(query+' ')?0.89:
      query.length>=5?1-distance(query,key)/Math.max(query.length,key.length):0
    return {row,score}
  }).filter(x=>x.score>=0.78).sort((a,b)=>b.score-a.score)
  return ranked.filter(x=>x.score>=ranked[0].score-0.07)
}
export function itemParts(input:string){
  const phrase=input.replace(/^(?:add|another)\s+/,'')
  const tokens=phrase.split(' ')
  const nums=quantities(phrase)
  const tax=nums.find(n=>tokens[n.end]==='percent'||tokens[n.start-1]==='gst')
  const rate=nums.find(n=>n!==tax&&(tokens[n.start-1]==='at'||tokens[n.start-1]==='rate'||tokens[n.end]==='rupees'||tokens[n.start-1]==='rupees'))
  const qty=nums.find(n=>n!==tax&&n!==rate)
  const start=qty?.start===0?qty.end:0
  const end=Math.min(tokens.length,...[rate,tax,qty?.start===0?undefined:qty].filter(n=>n!==undefined).map(n=>n.start))
  const name=tokens.slice(start,end).join(' ').replace(/\b(?:one|1) (?:piece|unit)$/, '').replace(/^(?:pieces?|units?|nos|kg) /,'').replace(/^(?:add|another)\s+/,'').replace(/\b(?:at|and|each|gst|rate|rupees|per piece)\b.*$/,'').trim()
  return {name,qty:qty?.value,rate:rate?.value,gst:tax?.value}
}
export function invoiceItems(input:string){
  const parts:string[]=[]
  let start=0
  for(const divider of input.matchAll(/\s+(?:and|then)\s+/g)){
    const end=divider.index!+divider[0].length
    const next=input.slice(end).split(' ')
    const quantity=quantities(next.join(' '))[0]
    if(quantity?.start!==0||['rupees','each','percent'].includes(next[quantity.end])||!itemParts(input.slice(start,divider.index)).name)continue
    parts.push(input.slice(start,divider.index))
    start=end
  }
  parts.push(input.slice(start))
  return {parts,gst:itemParts(parts[parts.length-1]).gst}
}
export function requestedDate(input:string,day:string){
  const iso=input.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0]
  if(iso)return iso
  if(/\byesterday\b/.test(input)){
    const date=new Date(day+'T00:00:00Z')
    date.setUTCDate(date.getUTCDate()-1)
    return date.toISOString().slice(0,10)
  }
  return day
}
