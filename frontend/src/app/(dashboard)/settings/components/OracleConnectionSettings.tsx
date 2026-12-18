import React, { useEffect, useState } from 'react';
import api from '@/lib/api';
import { toast } from 'react-hot-toast';

type Field = 'host' | 'port' | 'service' | 'user';
type Source = 'settings' | 'env';

interface ConnectionInfo {
  host: string;
  port: string;
  service: string;
  user: string;
  hasPassword: boolean;
  connected: boolean;
  sources: Record<Field | 'password', Source>;
}

interface TestResult {
  success: boolean;
  message?: string;
  dbUser?: string;
  dbName?: string;
  checks: Array<{ name: string; ok: boolean; message?: string }>;
}

const FIELDS: Array<{ key: Field; label: string; help: string }> = [
  { key: 'host', label: 'Host', help: 'Oracle EBS database server (e.g. 172.25.10.12).' },
  { key: 'port', label: 'Port', help: 'Listener port (e.g. 1522).' },
  { key: 'service', label: 'Service Name', help: 'Database service (e.g. PROD).' },
  { key: 'user', label: 'DB User', help: 'Needs INSERT on SG_GME_BATCH_INF and EXECUTE on GME_API_PUB (e.g. apps).' },
];

const errorText = (err: unknown, fallback: string) => {
  const msg = (err as { response?: { data?: { message?: string | string[] } } })?.response?.data?.message;
  return Array.isArray(msg) ? msg.join(', ') : msg || fallback;
};

function SourceBadge({ source }: { source?: Source }) {
  if (!source) return null;
  return source === 'settings' ? (
    <span className="ml-2 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700">Saved</span>
  ) : (
    <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">From .env</span>
  );
}

export default function OracleConnectionSettings() {
  const [info, setInfo] = useState<ConnectionInfo | null>(null);
  const [form, setForm] = useState<Record<Field, string>>({ host: '', port: '', service: '', user: '' });
  const [password, setPassword] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);

  const apply = (data: ConnectionInfo) => {
    setInfo(data);
    setForm({ host: data.host, port: data.port, service: data.service, user: data.user });
    setPassword('');
  };

  useEffect(() => {
    let cancelled = false;
    api
      .get<ConnectionInfo>('/api/v1/oracle/connection')
      .then((res) => !cancelled && apply(res.data))
      .catch((err) => toast.error(errorText(err, 'Failed to load Oracle connection settings')))
      .finally(() => !cancelled && setIsLoading(false));
    return () => {
      cancelled = true;
    };
  }, []);

  const payload = () => ({ ...form, ...(password ? { password } : {}) });

  const handleTest = async () => {
    setIsTesting(true);
    setTestResult(null);
    try {
      const res = await api.post<TestResult>('/api/v1/oracle/connection/test', payload());
      setTestResult(res.data);
    } catch (err) {
      setTestResult({ success: false, message: errorText(err, 'Test failed'), checks: [] });
    } finally {
      setIsTesting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.confirm('Save and switch the Oracle connection now? The system will reconnect immediately.')) return;
    setIsSaving(true);
    try {
      const res = await api.put<ConnectionInfo>('/api/v1/oracle/connection', payload());
      apply(res.data);
      toast.success('Oracle connection saved and reconnected');
    } catch (err) {
      toast.error(errorText(err, 'Failed to save Oracle connection'));
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return <div className="p-8 text-center text-muted-foreground">Loading Oracle connection...</div>;
  }

  return (
    <div className="bg-white rounded-lg border border-border shadow-sm p-6 max-w-3xl mt-6">
      <div className="flex items-center justify-between mb-1">
        <h2 className="text-xl font-semibold text-slate-900">Oracle EBS Connection</h2>
        {info && (
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-medium ${
              info.connected ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'
            }`}
          >
            {info.connected ? 'Connected' : 'Not connected'}
          </span>
        )}
      </div>
      <p className="text-sm text-muted-foreground mb-6">
        Used by every Oracle feature (Item Master, Sale Order, Auto Create Batch). Values not saved here come from the
        server&apos;s <code>.env</code> (ORACLE_DB_*). Saving tests the connection first and switches without a restart.
      </p>
      <form onSubmit={handleSave} className="space-y-6">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {FIELDS.map((f) => (
            <div key={f.key} className="space-y-2">
              <label className="text-sm font-medium text-slate-900">
                {f.label}
                <SourceBadge source={info?.sources[f.key]} />
              </label>
              <input
                type="text"
                value={form[f.key]}
                onChange={(e) => setForm((prev) => ({ ...prev, [f.key]: e.target.value }))}
                className="w-full rounded-md border border-input bg-white px-3 py-2 text-sm focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all"
                required
              />
              <p className="text-xs text-muted-foreground">{f.help}</p>
            </div>
          ))}
          <div className="space-y-2">
            <label className="text-sm font-medium text-slate-900">
              Password
              <SourceBadge source={info?.sources.password} />
            </label>
            <input
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={info?.hasPassword ? '•••••••• (unchanged)' : 'Enter password'}
              className="w-full rounded-md border border-input bg-white px-3 py-2 text-sm focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all"
              required={!info?.hasPassword}
            />
            <p className="text-xs text-muted-foreground">Leave blank to keep the current password. Stored encrypted.</p>
          </div>
        </div>

        {testResult && (
          <div
            className={`rounded-md border p-3 text-sm ${
              testResult.success ? 'border-emerald-200 bg-emerald-50' : 'border-red-200 bg-red-50'
            }`}
          >
            {testResult.success ? (
              <>
                <div className="font-medium text-emerald-800">
                  Connected as {testResult.dbUser} on {testResult.dbName}
                </div>
                <ul className="mt-2 space-y-1">
                  {testResult.checks.map((c) => (
                    <li key={c.name} className={c.ok ? 'text-emerald-700' : 'text-red-700'}>
                      {c.ok ? '✓' : '✗'} {c.name}
                      {c.message ? ` — ${c.message}` : ''}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <div className="text-red-700">Connection failed: {testResult.message}</div>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-4 border-t border-border">
          <button
            type="button"
            onClick={handleTest}
            disabled={isTesting || isSaving}
            className="px-4 py-2 border border-border rounded-md text-sm font-medium hover:bg-slate-50 disabled:opacity-50"
          >
            {isTesting ? 'Testing...' : 'Test Connection'}
          </button>
          <button
            type="submit"
            disabled={isSaving || isTesting}
            className="px-4 py-2 bg-primary text-white rounded-md text-sm font-medium hover:bg-primary/90 disabled:opacity-50"
          >
            {isSaving ? 'Saving...' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}
