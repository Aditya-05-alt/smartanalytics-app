'use client';
// A form bound to a server action that returns { ok, message }; shows the message under it.
import { useActionState, useContext, useEffect } from 'react';
import { FreezeNavContext } from './FreezeContext';

type Result = { ok: boolean; message: string } | null;

export default function ActionForm({
  action, children, submit, className = 'form-grid',
}: {
  action: (prev: Result, form: FormData) => Promise<Result>;
  children: React.ReactNode;
  submit: string;
  className?: string;
}) {
  const [state, run, pending] = useActionState(action, null);
  const invalidate = useContext(FreezeNavContext)?.invalidate;
  // Drop the cached report so new spend shows the next time it opens.
  // (Partial warehouse syncs report an error after saving, so this runs on any result.)
  useEffect(() => { if (state && invalidate) invalidate(['report']); }, [state, invalidate]);
  return (
    <form action={run}>
      <div className={className}>
        {children}
        <div><button className="btn" type="submit" disabled={pending}>{pending ? 'Working…' : submit}</button></div>
      </div>
      {state && <p className={'note ' + (state.ok ? 'msg-ok' : 'msg-err')} role="status" style={{ marginTop: 8 }}>{state.message}</p>}
    </form>
  );
}
