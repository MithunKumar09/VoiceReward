import { headers } from 'next/headers';
import { AppShell } from '../features/shell/AppShell.tsx';

export default async function Page() {
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return <AppShell nonce={nonce} />;
}
