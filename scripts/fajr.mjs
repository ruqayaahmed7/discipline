import { createRequire } from 'module';
const require=createRequire(import.meta.url);
const webpush=require('web-push');
const adhan=require('adhan');
const {PUSH_SUB,VAPID_PRIVATE,TEST}=process.env;
const PUBLIC='BGSboenxrU_44sC5U8mur7V3OUBj0qUynqTlTASuz4YIw76p4B0KbS0jqyelu2i522PjKfYlQU78EzNZdyfm-Kg';
const METHOD=process.env.METHOD||'MuslimWorldLeague',OFFSET=+(process.env.OFFSET_MIN||0),REPEAT=+(process.env.REPEAT||4),GAP=+(process.env.GAP_MIN||4);
if(!PUSH_SUB||!VAPID_PRIVATE){console.error('Missing PUSH_SUB or VAPID_PRIVATE secret');process.exit(1)}
webpush.setVapidDetails('mailto:ruqayaahmed7@users.noreply.github.com',PUBLIC,VAPID_PRIVATE);
const sub=JSON.parse(PUSH_SUB);
const send=(body,i)=>webpush.sendNotification(sub,JSON.stringify({title:'منبه الفجر',body,tag:'fajr',url:'./'}),{TTL:1800,urgency:'high'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const fmt=d=>d.toLocaleTimeString('en-GB',{timeZone:'Asia/Baghdad',hour:'2-digit',minute:'2-digit'});
if(TEST==='true'){await send('تجربة: الإشعارات شغّالة ✓');console.log('test sent');process.exit(0)}
const bag=new Date(new Date().toLocaleString('en-US',{timeZone:'Asia/Baghdad'}));
const t=new adhan.PrayerTimes(new adhan.Coordinates(33.3152,44.3661),new Date(bag.getFullYear(),bag.getMonth(),bag.getDate()),adhan.CalculationMethod[METHOD]());
const at=new Date(t.fajr.getTime()+OFFSET*60000);console.log('Fajr',fmt(t.fajr),'alarm at',fmt(at),'method',METHOD);
const wait=at.getTime()-Date.now();if(wait<-30*60000){console.log('Too late for today, skipping');process.exit(0)}
if(wait>0)await sleep(wait);
const msgs=['حان وقت صلاة الفجر 🤍 قومي','بعدج ما قمتي؟ الفجر ما ينتظر','قومي هسه، وافتحي الموقع وصوّري السجادة','آخر تذكير: الصلاة خير من النوم'];
for(let i=0;i<REPEAT;i++){try{await send(msgs[i%msgs.length]+' · الفجر '+fmt(t.fajr),i);console.log('sent',i+1)}catch(e){console.error('send failed',e.statusCode,e.body);if(e.statusCode===404||e.statusCode===410)process.exit(1)}if(i<REPEAT-1)await sleep(GAP*60000)}
