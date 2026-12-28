import { useState, useMemo, useCallback } from 'react';
import toast from 'react-hot-toast';
import { getPasswordRequirements, getPasswordStrength, generateStrongPassword } from '@/lib/security';

export function usePasswordManagement({ role, roll_no, isPasswordSet, onSuccess }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwSaving, setPwSaving] = useState(false);

  const requirements = useMemo(() => getPasswordRequirements(newPassword), [newPassword]);
  const pwStrength = useMemo(() => getPasswordStrength(newPassword, requirements), [newPassword, requirements]);

  const generatePassword = useCallback(() => {
    const pw = generateStrongPassword();
    setNewPassword(pw);
    setConfirmPassword(pw);
    toast.success('Strong password generated!');
  }, []);

  const isStaffRole = role === 'staff' || ['faculty', 'hod', 'admission', 'scholarship'].includes(role);

  const handleSavePassword = async () => {
    if (isStaffRole) {
      if (!currentPassword || !newPassword || !confirmPassword) {
        toast.error('Please fill all password fields');
        return;
      }
      if (currentPassword === newPassword) {
        toast.error('New password must be different from the current password');
        return;
      }
    }

    if (newPassword !== confirmPassword) {
      toast.error('Passwords do not match');
      return;
    }

    if (!isStaffRole && !/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^a-zA-Z\d]).{8,}$/.test(newPassword)) {
      toast.error('Password must be at least 8 characters with uppercase, lowercase, number, and special character.');
      return;
    }
    
    setPwSaving(true);
    try {
      const url = isStaffRole ? '/api/auth/change-password/staff' : '/api/student/set-password';
      const body = isStaffRole 
        ? { oldPassword: currentPassword, newPassword }
        : { rollno: roll_no, password: newPassword, currentPassword: isPasswordSet ? currentPassword : null };

      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      
      if (res.ok) {
        toast.success(isStaffRole ? 'Password updated successfully.' : (isPasswordSet ? 'Password updated.' : 'Password set successfully.'));
        setNewPassword('');
        setConfirmPassword('');
        setCurrentPassword('');
        if (onSuccess) onSuccess();
        return true;
      } else {
        const data = await res.json();
        toast.error(data.error || data.message || 'Unable to update password. Please verify your current password and try again.');
      }
    } catch {
      toast.error('Unable to connect to the server. Please check your internet connection and try again.');
    } finally {
      setPwSaving(false);
    }
    return false;
  };

  return {
    currentPassword, setCurrentPassword,
    newPassword, setNewPassword,
    confirmPassword, setConfirmPassword,
    pwSaving,
    requirements,
    pwStrength,
    generatePassword,
    onSavePassword: handleSavePassword
  };
}
