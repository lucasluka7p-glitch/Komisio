import test from 'node:test';
import assert from 'node:assert/strict';
import type {Prisma} from '@prisma/client';
import {extractDocumentFields} from '../lib/document-extraction';
import {saleGivenNames} from '../lib/sale-given-names';
import {prepareWhatsAppProvider} from '../lib/server/whatsapp-provider';
import {compactProviderReview} from '../lib/whatsapp-review';

const buyer={buyerLastName:'LE GRAND',buyerFirstName:'Léa',buyerBirthDate:'1990-03-02',registration:'AB-123-CD',vin:'VF123456789012345'};
function sale(line:string){
  return {extraction:extractDocumentFields([
    'CERTIFICAT DE CESSION D’UN VEHICULE D’OCCASION','Ancien propriétaire',
    'Je soussigné(e), AUTRE PAUL','Nouveau propriétaire',line,
    'Né(e) le 02/03/1990 à LYON','Signature'
  ].join('\n'),'unknown')};
}
const file=sale('Je soussigné(e), LE GRAND LEA MARIE FLORE');
test('Cerfa : conserve le nom composé et tous les prénoms du nouveau propriétaire',()=>{
  assert.equal(saleGivenNames(buyer,[file]),'Léa MARIE FLORE');
  assert.equal(saleGivenNames(buyer,[sale('Je soussigné(e),\nLE GRAND LEA, Anne-Marie, Inès')]),'Léa Anne-Marie Inès');
  assert.equal(saleGivenNames({...buyer,buyerFirstName:'Léa Marie'},[file]),'Léa Marie FLORE');
});
test('Ne complète pas une identité ambiguë, exclue ou contradictoire',()=>{
  for(const name of ['LE GRAND LEANA MARIE','LE GRAND LEA SIRET','GRAND LEA MARIE','LE GRAND LEA'])
    assert.equal(saleGivenNames(buyer,[sale('Je soussigné(e), '+name)]),undefined);
  assert.equal(saleGivenNames(buyer,[{...file,fieldKey:'excluded_document'}]),undefined);
  assert.equal(saleGivenNames({...buyer,buyerBirthDate:'1991-03-02'},[file]),undefined);
  assert.equal(saleGivenNames(buyer,[file,sale('Je soussigné(e), LE GRAND LEA JULIE')]),undefined);
  const row={registration:buyer.registration,vin:buyer.vin,fullName:'LE GRAND LEA MARIE'};
  const evidence={extraction:{saleIdentityEvidence:[row]}};
  assert.equal(saleGivenNames(buyer,[evidence]),'Léa MARIE');
  assert.equal(saleGivenNames({...buyer,vin:'VF123456789012346'},[evidence]),undefined);
});
test('Le récapitulatif WhatsApp et la fiche fournisseur utilisent les mêmes prénoms',async()=>{
  const tx={workflowSettings:{findUnique:async()=>({processingDestination:'PRESIDENTSIV'})},
    whatsAppFile:{findMany:async()=>[file]},service:{findUnique:async()=>({name:'Carte grise'})}} as unknown as Prisma.TransactionClient;
  const providerAnswers={nouveauType:'PHYSIQUE',civilite:'MME',prenoms:'Léa',ancienType:'PHYSIQUE',ancienNom:'AUTRE PAUL',
    numeroFormule:'2024AB12345',lieuNaissanceCommune:'LYON',lieuNaissanceDepartement:'69',neEtranger:'false',
    adresseLigne1:'1 rue du Test',adresseCodePostal:'69001',adresseVille:'LYON',cotitulaireKind:'absent'};
  for(const givenNamesEdited of [false,true]){
    const result=await prepareWhatsAppProvider(tx,{id:'test',number:1,serviceId:'carte-grise',customerName:'Test',fields:buyer,ocrState:{providerAnswers,givenNamesEdited}});
    assert.ok(result);
    assert.deepEqual([...result.missing,...result.issues],[]);
    const expected=givenNamesEdited?'Léa':'Léa MARIE FLORE';
    assert.ok(compactProviderReview(result.fields).join('\n').includes('LE GRAND · '+expected+' ·'));
    const next=result.payload.nouveauTitulaire as {identite:{prenoms:string}};
    assert.equal(next.identite.prenoms,expected.toUpperCase());
  }
});
