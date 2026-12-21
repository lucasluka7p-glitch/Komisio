import { notFound } from 'next/navigation';
import { DossierPortal } from '@/components/dossier-portal';

export const metadata = { title:'Mon dossier | Komisio',robots:{index:false,follow:false},referrer:'no-referrer' as const };
export default async function Page({params}:{params:Promise<{id:string}>}) {
  const {id} = await params;
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) notFound();
  return <DossierPortal id={id}/>;
}
