import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { problemMessage, type Api } from '../../lib/api.ts';

interface User {
  id: string;
  email: string;
  displayName: string;
  status: string;
  mfaEnabled: boolean;
}

interface Role {
  code: string;
  name: string;
}

/**
 * User administration (05 §11.3): list, invite when the principal holds user:write, and replace a
 * user's roles when it also holds role:read.
 */
export function Users({
  api,
  canWrite,
  canAssignRoles,
}: {
  api: Api;
  canWrite: boolean;
  canAssignRoles: boolean;
}) {
  const [users, setUsers] = useState<User[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [editing, setEditing] = useState<(User & { roles: string[] }) | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);

  const load = useCallback(async () => {
    setUsers((await api.request<{ data: User[] }>('GET', '/users')).data);
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!canAssignRoles) return;
    void (async () => {
      const { data } = await api.request<{ data: Role[] }>('GET', '/roles');
      // 00 §4.2: INGEST_SERVICE belongs to API keys only, so it is never offered for a person.
      setRoles(data.filter((r) => r.code !== 'INGEST_SERVICE'));
    })();
  }, [api, canAssignRoles]);

  const invite = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setInviting(true);
    try {
      await api.request('POST', '/users', {
        email: String(form.get('email')),
        displayName: String(form.get('displayName')),
      });
      setMessage('Invitation sent.');
      (e.target as HTMLFormElement).reset();
      await load();
    } catch (err) {
      setMessage(problemMessage(err, 'The invitation failed'));
    } finally {
      setInviting(false);
    }
  };

  const edit = async (id: string) => {
    try {
      setEditing(await api.request<User & { roles: string[] }>('GET', `/users/${id}`));
      setMessage(null);
    } catch (err) {
      setMessage(problemMessage(err, 'The user could not be loaded'));
    }
  };

  const saveRoles = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editing) return;
    const roleCodes = new FormData(e.currentTarget).getAll('roleCodes').map(String);
    try {
      await api.request('PUT', `/users/${editing.id}/roles`, { roleCodes });
      setMessage(`Roles saved for ${editing.displayName}.`);
      setEditing(null);
      await load();
    } catch (err) {
      setMessage(problemMessage(err, 'The roles could not be saved'));
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Page Header */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <div>
          <h2 className="ts-page-title" style={{ margin: '0 0 4px 0' }}>
            Users
          </h2>
          <p style={{ color: 'var(--ts-text-secondary)', fontSize: 13, margin: 0 }}>
            Manage identity, system access rights, role delegations, and security enrolments.
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="ts-badge ts-badge-info">{users.length} Users</span>
        </div>
      </div>

      {message && (
        <div className="ts-alert ts-alert-success" role="status">
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            style={{ flexShrink: 0 }}
          >
            <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
            <polyline points="22 4 12 14.01 9 11.01" />
          </svg>
          <div>{message}</div>
        </div>
      )}

      {/* Users Table */}
      <div className="ts-table-container">
        <table className="ts-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th>Status</th>
              <th>MFA</th>
              {canAssignRoles && <th style={{ textAlign: 'right' }}>Roles</th>}
            </tr>
          </thead>
          <tbody>
            {users.length === 0 ? (
              <tr>
                <td
                  colSpan={canAssignRoles ? 5 : 4}
                  style={{ padding: 30, textAlign: 'center', color: 'var(--ts-text-tertiary)' }}
                >
                  No users found.
                </td>
              </tr>
            ) : (
              users.map((u) => (
                <tr key={u.id}>
                  <td style={{ fontWeight: 600, color: 'var(--ts-text-primary)' }}>{u.displayName}</td>
                  <td
                    style={{
                      color: 'var(--ts-text-secondary)',
                      fontFamily: 'var(--ts-font-mono)',
                      fontSize: 12,
                    }}
                  >
                    {u.email}
                  </td>
                  <td>
                    <span
                      className={`ts-badge ${
                        u.status === 'ACTIVE'
                          ? 'ts-badge-success'
                          : u.status === 'INVITED'
                            ? 'ts-badge-info'
                            : 'ts-badge-danger'
                      }`}
                    >
                      {u.status}
                    </span>
                  </td>
                  <td>
                    <span className={`ts-badge ${u.mfaEnabled ? 'ts-badge-success' : 'ts-badge-warning'}`}>
                      {u.mfaEnabled ? 'Enabled' : 'Disabled'}
                    </span>
                  </td>
                  {canAssignRoles && (
                    <td style={{ textAlign: 'right' }}>
                      <button
                        type="button"
                        onClick={() => void edit(u.id)}
                        className="ts-btn ts-btn-secondary ts-btn-sm"
                      >
                        Edit roles
                      </button>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Role Assignment Modal / Panel */}
      {editing && (
        <div
          className="ts-card"
          style={{
            backgroundColor: 'var(--ts-bg-surface-elevated)',
            border: '1px solid var(--ts-border-medium)',
          }}
        >
          <div className="ts-card-header">
            <div>
              <h3 className="ts-card-title">Roles for {editing.displayName}</h3>
              <p className="ts-card-subtitle">{editing.email}</p>
            </div>
            <button
              type="button"
              onClick={() => setEditing(null)}
              className="ts-btn ts-btn-secondary ts-btn-sm"
            >
              Close
            </button>
          </div>
          <form
            key={editing.id}
            onSubmit={(e) => void saveRoles(e)}
            style={{ display: 'flex', flexDirection: 'column', gap: 16 }}
          >
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))',
                gap: 10,
              }}
            >
              {roles.map((r) => (
                <label
                  key={r.code}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '8px 12px',
                    backgroundColor: 'var(--ts-bg-input)',
                    borderRadius: 'var(--ts-radius-md)',
                    border: '1px solid var(--ts-border-subtle)',
                    cursor: 'pointer',
                    fontSize: 13,
                  }}
                >
                  <input
                    type="checkbox"
                    name="roleCodes"
                    value={r.code}
                    defaultChecked={editing.roles.includes(r.code)}
                    style={{ accentColor: 'var(--ts-primary)' }}
                  />
                  <span>{r.name}</span>
                </label>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
              <button type="submit" className="ts-btn ts-btn-primary">
                Save roles
              </button>
              <button type="button" onClick={() => setEditing(null)} className="ts-btn ts-btn-secondary">
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Invite User Card */}
      {canWrite && (
        <div className="ts-card" style={{ maxWidth: 480 }}>
          <div className="ts-card-header">
            <h3 className="ts-card-title">Invite a user</h3>
          </div>
          <form
            onSubmit={(e) => void invite(e)}
            style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
          >
            <div>
              <label className="ts-label" htmlFor="invite-name">
                Full Name
              </label>
              <input
                id="invite-name"
                name="displayName"
                className="ts-input"
                placeholder="e.g. Jane Doe"
                required
              />
            </div>
            <div>
              <label className="ts-label" htmlFor="invite-email">
                Email Address
              </label>
              <input
                id="invite-email"
                name="email"
                type="email"
                className="ts-input"
                placeholder="jane.doe@firm.com"
                required
              />
            </div>
            <button
              type="submit"
              className="ts-btn ts-btn-primary"
              disabled={inviting}
              style={{ alignSelf: 'flex-start', marginTop: 4 }}
            >
              {inviting ? 'Sending…' : 'Send invitation'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
