import { useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import { getNotificationPreferences, saveNotificationPreferences } from '../api.js';
import FormField from './FormField.jsx';

export default function NotificationPreferences({ session }) {
  const [values, setValues] = useState(null);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setFeedback(null);
    getNotificationPreferences(session.id, session.token).then(({ preferences }) => {
      if (active) setValues(preferences);
    }).catch(error => {
      if (active) setFeedback({ type: 'error', message: error.message });
    });
    return () => { active = false; };
  }, [session.id, session.token, attempt]);

  function change(event) {
    const { name, type, checked, value } = event.target;
    setValues(current => ({ ...current, [name]: type === 'checkbox' ? checked : value }));
    setFeedback(null);
  }

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const { preferences } = await saveNotificationPreferences(session.id, {
        ...values,
        positionThreshold: Number(values.positionThreshold),
        minutesThreshold: Number(values.minutesThreshold),
      }, session.token);
      setValues(preferences);
      setFeedback({ type: 'success', message: 'Notification preferences saved.' });
    } catch (error) {
      setFeedback({ type: 'error', message: error.message });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby="readiness-heading">
      <div className="account-settings-password account-settings-header"><h2 id="readiness-heading">Queue notifications</h2></div>
      {values ? (
        <form onSubmit={save}>
          <fieldset className="readiness-options" aria-labelledby="readiness-heading" disabled={saving}>
            <label><input name="approachingEnabled" type="checkbox" checked={values.approachingEnabled} onChange={change} /> Alert me when my turn is approaching</label>
            <p className="field-hint">Send one alert when I reach either threshold.</p>
            <div className="account-settings-fields">
              <FormField id="positionThreshold" name="positionThreshold" label="Queue position" type="number" min="2" max="50" required value={values.positionThreshold} onChange={change} />
              <FormField id="minutesThreshold" name="minutesThreshold" label="Estimated minutes remaining" hint="Use 0 for position alerts only." type="number" min="0" max="120" required value={values.minutesThreshold} onChange={change} />
            </div>
            <label><input name="nextEnabled" type="checkbox" checked={values.nextEnabled} onChange={change} /> Alert me when I’m next to be served</label>
          </fieldset>
          <div className="account-settings-actions"><button className="primary-button" type="submit" disabled={saving}><Save size={16} />Save notifications</button></div>
        </form>
      ) : feedback ? (
        <button className="text-button" type="button" onClick={() => setAttempt(value => value + 1)}>Retry loading preferences</button>
      ) : <p role="status">Loading preferences…</p>}
      {feedback && <p className={`settings-feedback ${feedback.type}`} role="status">{feedback.message}</p>}
    </section>
  );
}
