import { useState } from 'react';
import { formatDateTime } from '../../../../packages/shared/index.js';
import { shop } from '../backend.js';
import { Icon } from '../Icon.jsx';
import { Group, Pane } from '../Pane.jsx';
import { SheetForm } from '../SheetForm.jsx';
import { useLoad } from '../useLoad.js';

const ROLES = { cashier: 'Cashier', manager: 'Branch manager', owner: 'Owner' };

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
  return <Pane title="Staff and Branches" error={error} loading={!data}
    action={<button className="plain strong" onClick={() => setPerson({ email: '', name: '', role: 'cashier', branchId: me.branch.id, active: true })}>Add Person</button>}>
      {data && <>
          <Group title="Staff">
            {data.staff.map(s => <li key={s.id}><button className="row" onClick={() => setPerson(s)}>
                <span className="row-text"><span>{s.name}</span><small>{s.email}</small></span>
                <span className="row-end"><span>{s.active ? ROLES[s.role] : 'No access'}</span><small>{branchName(s.branchId)}</small></span><Icon name="chevron" /></button></li>)}
          </Group>
          <Group title="Branches">
            {me.branches.map(b => <li key={b.id}><button className="row" onClick={() => setBranch(b)}><span className="row-text"><span>{b.name}</span><small>{b.address}</small></span><Icon name="chevron" /></button></li>)}
          </Group>
          {data.activity.length > 0 && <Group title="Activity">
              {data.activity.map(a => <li key={a.id} className="row"><span className="row-text"><span>{a.what}</span><small>{a.staff} · {a.branch} · {formatDateTime(a.createdAt)}</small></span></li>)}
            </Group>}
        </>}
      {person && <PersonSheet person={person} me={me} onClose={() => setPerson(null)} onDone={done} />}
      {branch && <BranchSheet branch={branch} onClose={() => setBranch(null)} onDone={done} />}
    </Pane>;
}

function PersonSheet({ person, me, onClose, onDone }) {
  const [p, setP] = useState(person);
  const set = key => e => setP({ ...p, [key]: e.target.value });
  const isMe = person.id === me.id;
  return <SheetForm title={person.id ? 'Edit Person' : 'Add Person'} action="Save" valid={p.name.trim() !== '' && p.email.trim() !== ''} onClose={onClose} onSubmit={async () => {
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

function BranchSheet({ branch, onClose, onDone }) {
  const [b, setB] = useState(branch);
  const set = key => e => setB({ ...b, [key]: e.target.value });
  return <SheetForm title={branch.code} action="Save" valid={b.name.trim() !== ''} onClose={onClose} onSubmit={async () => {
    await shop.saveBranch(b);
    await onDone();
  }}>
      <div className="group">
        <label className="field"><span>Name</span><input required maxLength={100} value={b.name} onChange={set('name')} /></label>
        <label className="field"><span>Address</span><input maxLength={200} value={b.address} onChange={set('address')} /></label>
        <label className="field"><span>Phone</span><input maxLength={30} value={b.phone} onChange={set('phone')} /></label>
      </div>
    </SheetForm>;
}
