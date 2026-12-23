import { useState } from 'react';
import { BranchSheet, ROLES } from './admin/StaffScreen.jsx';
import { Pane, Panel, Segments } from './Pane.jsx';
import { saveSettings, useSettings } from './settings.js';

export function SettingsScreen({ me, refreshMe, leave }) {
  const settings = useSettings();
  const [editing, setEditing] = useState(false);
  // The branch list has the address and phone; the branch on `me` does not.
  const branch = me.branches.find(b => b.id === me.branch.id);

  return <Pane title="Settings">
      <div className="settings">
        <Panel title="This computer">
          <div className="group">
            <div className="field"><span>Appearance</span><Segments label="Appearance" options={{ auto: 'Automatic', light: 'Light', dark: 'Dark' }} value={settings.theme} onChange={theme => saveSettings({ theme })} /></div>
            <div className="field"><span>Receipt paper</span><Segments label="Receipt paper" options={{ 80: '80 mm', 58: '58 mm' }} value={settings.paper} onChange={paper => saveSettings({ paper })} /></div>
            <label className="field"><span>Print a receipt after every sale</span><input type="checkbox" checked={settings.autoPrint} onChange={e => saveSettings({ autoPrint: e.target.checked })} /></label>
          </div>
        </Panel>
        <Panel title="Branch details on receipts" action={me.role === 'owner' && <button className="plain" onClick={() => setEditing(true)}>Edit</button>}>
          <div className="group">
            <p className="field"><span>Name</span><span>{branch.name}</span></p>
            <p className="field"><span>Address</span><span>{branch.address || 'Not set'}</span></p>
            <p className="field"><span>Phone</span><span>{branch.phone || 'Not set'}</span></p>
          </div>
        </Panel>
        <Panel title="Signed in" action={<button className="plain" onClick={leave}>Sign Out</button>}>
          <div className="group">
            <p className="field"><span>Name</span><span>{me.name}</span></p>
            <p className="field"><span>Role</span><span>{ROLES[me.role]}</span></p>
          </div>
        </Panel>
      </div>
      {editing && <BranchSheet branch={branch} onClose={() => setEditing(false)} onDone={async () => {
        await refreshMe();
        setEditing(false);
      }} />}
    </Pane>;
}
