import React, { useEffect, useState } from 'react';
import api from '@/lib/api';
import { toast } from 'react-hot-toast';

// Defaults = values used by the old sun-planner; the backend uses the same defaults when unset
const DEFAULTS = {
  erp_batch_enabled: 'true',
  erp_batch_user_id: '1228',
  erp_batch_resp_id: '51637',
  erp_batch_resp_appl_id: '552',
  erp_batch_org_code: 'PRD',
  erp_recipe_owner_org_id: '122',
};
type BatchSettings = typeof DEFAULTS;

const FIELDS: Array<{ key: keyof BatchSettings; label: string; help: string }> = [
  { key: 'erp_batch_user_id', label: 'EBS User ID', help: 'FND user used to create batches (FND_GLOBAL.APPS_INITIALIZE).' },
  { key: 'erp_batch_resp_id', label: 'Responsibility ID', help: 'Responsibility used to call GME_API_PUB.CREATE_BATCH.' },
  { key: 'erp_batch_resp_appl_id', label: 'Responsibility Application ID', help: 'Application ID of the responsibility.' },
  { key: 'erp_batch_org_code', label: 'Organization Code', help: 'OPM organization of the batches (e.g. PRD).' },
  { key: 'erp_recipe_owner_org_id', label: 'Recipe Owner Organization ID', help: 'Recipes are listed from this owner organization.' },
];

export default function ErpBatchSettings() {
  const [settings, setSettings] = useState<BatchSettings>(DEFAULTS);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .get('/api/v1/system-settings')
      .then((res) => {
        if (cancelled) return;
        const next = { ...DEFAULTS };
        for (const s of (res.data || []) as Array<{ key: string; value: string }>) {
          if (s.key in next) next[s.key as keyof BatchSettings] = s.value;
        }
        setSettings(next);
      })
      .catch(() => toast.error('Failed to load Auto Create Batch settings'))
      .finally(() => !cancelled && setIsLoading(false));
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      await api.post('/api/v1/system-settings', {
        settings: Object.entries(settings).map(([key, value]) => ({ key, value, category: 'ERP_BATCH' })),
      });
      toast.success('Auto Create Batch settings saved');
    } catch {
      toast.error('Failed to save Auto Create Batch settings');
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return <div className="p-8 text-center text-muted-foreground">Loading settings...</div>;
  }

  return (
    <div className="bg-white rounded-lg border border-border shadow-sm p-6 max-w-3xl mt-6">
      <h2 className="text-xl font-semibold text-slate-900 mb-1">Auto Create Batch (DPS → Oracle EBS)</h2>
      <p className="text-sm text-muted-foreground mb-6">
        Used by the &quot;Auto Create Batch&quot; card on the DPS screen. Batches are created in EBS for real.
      </p>
      <form onSubmit={handleSave} className="space-y-6">
        <label className="flex items-center gap-2 text-sm font-medium text-slate-900">
          <input
            type="checkbox"
            checked={settings.erp_batch_enabled !== 'false'}
            onChange={(e) => setSettings((prev) => ({ ...prev, erp_batch_enabled: e.target.checked ? 'true' : 'false' }))}
          />
          Enable Auto Create Batch
        </label>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {FIELDS.map((f) => (
            <div key={f.key} className="space-y-2">
              <label className="text-sm font-medium text-slate-900">{f.label}</label>
              <input
                type="text"
                value={settings[f.key]}
                onChange={(e) => setSettings((prev) => ({ ...prev, [f.key]: e.target.value }))}
                className="w-full rounded-md border border-input bg-white px-3 py-2 text-sm focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all"
                required
              />
              <p className="text-xs text-muted-foreground">{f.help}</p>
            </div>
          ))}
        </div>
        <div className="flex justify-end pt-4 border-t border-border">
          <button
            type="submit"
            disabled={isSaving}
            className="px-4 py-2 bg-primary text-white rounded-md text-sm font-medium hover:bg-primary/90 disabled:opacity-50"
          >
            {isSaving ? 'Saving...' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}
