import { useState } from 'react';
import { shop } from '../backend.js';
import { when } from '../days.js';
import { quantityOf } from '../quantity.js';
import { CountItems, countsReady, countsToItems, ItemsEditor, linesReady, toItems } from '../ItemsEditor.jsx';
import { AtRest, Pane, Panel } from '../Pane.jsx';
import { ConfirmButton, SheetForm } from '../SheetForm.jsx';
import { Table } from '../Table.jsx';
import { useLoad } from '../useLoad.js';

const STATUS = { requested: 'Requested', sent: 'On the way', received: 'Received', cancelled: 'Cancelled' };

export function TransfersScreen({ me, products, refreshProducts }) {
  const { data, error, refresh } = useLoad(shop.transfers);
  const [openId, setOpenId] = useState(null);
  const [asking, setAsking] = useState(false);
  const here = me.branch.id;
  const name = id => me.branches.find(b => b.id === id)?.name;
  const transfer = data?.find(t => t.id === openId);
  const reload = () => Promise.all([refresh(), refreshProducts().catch(() => {})]);

  const waiting = t => (t.status === 'requested' && t.from === here) || (t.status === 'sent' && t.to === here);
  const open = t => ['requested', 'sent'].includes(t.status);
  const groups = data && [
    ['Needs you', data.filter(waiting)],
    ['Waiting for the other branch', data.filter(t => open(t) && !waiting(t))],
    ['Finished', data.filter(t => !open(t))]
  ].filter(([, list]) => list.length);

  return <Pane title="Transfers" error={error} loading={!data} action={<button className="primary" onClick={() => setAsking(true)}>Request stock</button>}>
      <div className="stack">{groups?.map(([title, list]) => <Panel key={title} title={title}>
          <Table label={title} rows={list} onOpen={t => setOpenId(t.id)} columns={[
            { label: 'Branch', cell: t => t.to === here ? `From ${name(t.from)}` : `To ${name(t.to)}`, sub: t => `${t.number} · ${when(t.createdAt)}` },
            { label: 'Number', wide: true, cell: t => t.number },
            { label: 'Requested', wide: true, cell: t => when(t.createdAt) },
            { label: 'By', wide: true, extraWide: true, cell: t => t.requestedBy },
            { label: 'Items', wide: true, end: true, cell: t => t.items.length },
            { label: 'Status', cell: t => t.items.some(i => i.received !== null && i.received < i.sent)
              ? <span className="status bad">Items missing</span> : <span className={`status ${t.status}`}>{STATUS[t.status]}</span> }
          ]} />
        </Panel>)}</div>
      {groups && !groups.length && <Panel><AtRest icon="transfers">No transfers yet</AtRest></Panel>}
      {asking && <RequestSheet me={me} products={products} onClose={() => setAsking(false)} onDone={async () => {
        setAsking(false);
        await refresh();
      }} />}
      {transfer && <TransferSheet key={`${transfer.id}${transfer.status}`} transfer={transfer} here={here} name={name} onClose={() => setOpenId(null)} onDone={async () => {
        setOpenId(null);
        await reload();
      }} />}
    </Pane>;
}

function RequestSheet({ me, products, onClose, onDone }) {
  const [id] = useState(() => crypto.randomUUID());
  const others = me.branches.filter(b => b.id !== me.branch.id);
  const [from, setFrom] = useState(others[0].id);
  const [lines, setLines] = useState({});
  const [note, setNote] = useState('');
  return <SheetForm title="Request stock" action="Send" valid={linesReady(lines)} onClose={onClose} onSubmit={async () => {
    await shop.requestTransfer({ id, from, items: toItems(lines), note });
    await onDone();
  }}>
      <div className="group">
        <label className="field"><span>From</span><select value={from} onChange={e => setFrom(e.target.value)}>{others.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        <p className="field"><span>To</span><span>{me.branch.name}</span></p>
      </div>
      <ItemsEditor products={products} lines={lines} onChange={setLines} detail={p => `${quantityOf(p.branches[from] ?? 0, p.unit)} there, ${p.available} here`} />
      <div className="group"><label className="field"><span>Note</span><input maxLength={200} placeholder="Optional" value={note} onChange={e => setNote(e.target.value)} /></label></div>
    </SheetForm>;
}

function TransferSheet({ transfer: t, here, name, onClose, onDone }) {
  const step = t.status === 'requested' && t.from === here ? 'sent' : t.status === 'sent' && t.to === here ? 'received' : null;
  const limit = i => step === 'sent' ? i.requested : i.sent;
  const items = step === 'received' ? t.items.filter(i => i.sent > 0) : t.items;
  const [counts, setCounts] = useState(() => Object.fromEntries(t.items.map(i => [i.productId, String((step === 'sent' ? i.requested : i.sent) ?? 0)])));

  return <SheetForm title={t.to === here ? `From ${name(t.from)}` : `To ${name(t.to)}`} dismiss="Close" action={step === 'sent' ? 'Send' : step === 'received' ? 'Receive' : undefined}
    valid={step === 'received' ? items.every(i => counts[i.productId] !== '' && Number(counts[i.productId]) >= 0 && Number(counts[i.productId]) <= limit(i)) : countsReady(items, counts, limit)} onClose={onClose} onSubmit={async () => {
    await shop.updateTransfer(t.id, step, countsToItems(counts));
    await onDone();
  }} extra={t.status === 'requested' && <ConfirmButton label={step ? 'Decline request' : 'Cancel request'} confirm={step ? 'Decline this request?' : 'Cancel this request?'} onConfirm={async () => {
      await shop.updateTransfer(t.id, 'cancelled');
      await onDone();
    }} />}>
      <div className="group">
        <p className="field"><span>Number</span><span>{t.number}</span></p>
        <p className="field"><span>From</span><span>{name(t.from)}</span></p>
        <p className="field"><span>To</span><span>{name(t.to)}</span></p>
        <p className="field"><span>Requested by</span><span>{t.requestedBy}</span></p>
        {t.sentAt && <p className="field"><span>Sent</span><span>{t.sentBy} · {when(t.sentAt)}</span></p>}
        {t.receivedAt && <p className="field"><span>Received</span><span>{t.receivedBy} · {when(t.receivedAt)}</span></p>}
        {t.note && <p className="field"><span>Note</span><span>{t.note}</span></p>}
      </div>
      {step ? <CountItems items={items} counts={counts} onChange={setCounts} label={step === 'sent' ? 'Sending' : 'Arrived'} limit={limit} />
        : <ul className="group">{t.items.map(i => <li key={i.productId} className="field"><span className="grow">{i.name}<br />
            <small className={i.received !== null && i.received < i.sent ? 'error' : ''}>{i.requested} requested{i.sent !== null && `, ${i.sent} sent`}{i.received !== null && `, ${i.received} arrived`}</small></span></li>)}</ul>}
    </SheetForm>;
}
