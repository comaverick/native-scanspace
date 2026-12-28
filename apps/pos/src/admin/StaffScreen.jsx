import { useState } from 'react';
import { shop } from '../backend.js';
import { when } from '../days.js';
import { Pane, Panel } from '../Pane.jsx';
import { LongBox, SheetForm } from '../SheetForm.jsx';
import { Table } from '../Table.jsx';
import { useLoad } from '../useLoad.js';

export const ROLES = { cashier: 'Cashier', manager: 'Branch manager', owner: 'Owner' };

export function StaffScreen({ me, refreshMe }) {
  const { data, error, refresh } = useLoad(shop.staff);
  const [person, setPerson] = useState(null);
  const [branch, setBranch] = useState(null);
  const branchName = id => me.branches.find(b => b.id === id)?.name;
  const done = async () => {
    setPerson(null);
    setBranch(null);
    await Promise.all([refresh(), refreshMe()]);
  };
  return <Pane title="Staff and branches" error={error} loading={!data}
    action={<button className="primary" onClick={() => setPerson({ email: '', name: '', role: 'cashier', branchId: me.branch.id, active: true })}>Add person</button>}>
      {data && <div className="columns">
          <div className="stack">
            <Panel title="Staff"><Table label="Staff" rows={data.staff} onOpen={setPerson} columns={[
              { label: 'Name', cell: s => s.name, sub: s => s.email },
              { label: 'Email', wide: true, cell: s => s.email },
              { label: 'Branch', wide: true, cell: s => branchName(s.branchId) },
              { label: 'Role', cell: s => s.active ? ROLES[s.role] : <span className="status bad">No access</span> }
            ]} /></Panel>
            {data.activity.length > 0 && <Panel title="Activity"><Table label="Activity" rows={data.activity} columns={[
              { label: 'What', cell: a => a.what, sub: a => `${a.staff} · ${a.branch} · ${when(a.createdAt)}` },
              { label: 'Who', wide: true, cell: a => a.staff },
              { label: 'Branch', wide: true, extraWide: true, cell: a => a.branch },
              { label: 'When', wide: true, cell: a => when(a.createdAt) }
            ]} /></Panel>}
          </div>
          <Panel title="Branches"><Table label="Branches" rows={me.branches} onOpen={setBranch} columns={[
            { label: 'Name', cell: b => b.name, sub: b => b.address },
            { label: 'Code', end: true, cell: b => b.code }
          ]} /></Panel>
        </div>}
      {person && <PersonSheet person={person} me={me} onClose={() => setPerson(null)} onDone={done} />}
      {branch && <BranchSheet branch={branch} onClose={() => setBranch(null)} onDone={done} />}
    </Pane>;
}

function PersonSheet({ person, me, onClose, onDone }) {
  const [p, setP] = useState(person);
  const set = key => e => setP({ ...p, [key]: e.target.value });
  const isMe = person.id === me.id;
  return <SheetForm slim title={person.id ? 'Edit person' : 'Add person'} action="Save" valid={p.name.trim() !== '' && p.email.trim() !== ''} onClose={onClose} onSubmit={async () => {
    await shop.saveStaff(p);
    await onDone();
  }}>
      {!person.id && <p className="note">They first choose New staff on the sign-in page and create their own password.</p>}
      <div className="group">
        <label className="field"><span>Email</span><input type="email" required readOnly={Boolean(person.id)} value={p.email} onChange={set('email')} /></label>
        <label className="field"><span>Name</span><input required maxLength={100} value={p.name} onChange={set('name')} /></label>
        <label className="field"><span>Role</span><select value={p.role} disabled={isMe} onChange={set('role')}>{Object.entries(ROLES).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></label>
        <label className="field"><span>Branch</span><select value={p.branchId} onChange={set('branchId')}>{me.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        <label className="field"><span>Can sign in</span><input type="checkbox" disabled={isMe} checked={p.active} onChange={e => setP({ ...p, active: e.target.checked })} /></label>
      </div>
    </SheetForm>;
}

export function BranchSheet({ branch, onClose, onDone }) {
  const [b, setB] = useState(branch);
  const set = key => e => setB({ ...b, [key]: e.target.value });
  return <SheetForm slim title="Edit branch" action="Save" valid={b.name.trim() !== ''} onClose={onClose} onSubmit={async () => {
    await shop.saveBranch(b);
    await onDone();
  }}>
      <div className="group">
        <p className="field"><span>Code</span><span>{branch.code}</span></p>
        <label className="field"><span>Name</span><input required maxLength={100} value={b.name} onChange={set('name')} /></label>
        <label className="field"><span>Address</span><LongBox maxLength={200} value={b.address} onChange={set('address')} /></label>
        <label className="field"><span>Phone</span><input maxLength={30} value={b.phone} onChange={set('phone')} /></label>
      </div>
    </SheetForm>;
}
