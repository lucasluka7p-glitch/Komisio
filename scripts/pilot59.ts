import {writeFile} from 'node:fs/promises';
import {recoverDossier} from '../lib/server/dossier-recovery';
import {db} from '../lib/server/db';
import {syncPresidentSivResults} from '../lib/server/presidentsiv-sync';

async function main(){
 const [step,output]=process.argv.slice(2);
 if(step==='link'&&output){
  if(!process.env.APP_URL&&process.env.RENDER_EXTERNAL_URL)process.env.APP_URL=process.env.RENDER_EXTERNAL_URL;
  const href=await recoverDossier(59);
  await writeFile(output,href+'\n',{mode:0o600,flag:'wx'});
  return;
 }
 if(step!=='pdf')throw Error();
 const rows=await db.presidentSivSubmission.findMany({where:{order:{number:59,status:{in:['PROCESSING','COMPLETED']},billingMode:'DIRECT',serviceId:'carte-grise'},
  externalReference:{not:null},submittedAt:{not:null}},take:2});
 if(rows.length!==1||rows[0].reviewRequired)throw Error();
 const rule=await db.dossierRestriction.findUnique({where:{orderId:rows[0].orderId}});
 if(!rule||rule.revokedAt)throw Error();
 const result=await syncPresidentSivResults(rows[0].id,true);
 if(!result.synced||result.files!==1)throw Error();
}
main().catch(()=>{console.error('Pilote non confirmé. Aucune relance automatique.');process.exitCode=1;}).finally(()=>db.$disconnect());
