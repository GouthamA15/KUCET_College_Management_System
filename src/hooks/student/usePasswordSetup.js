'use client';
import { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';

export default function usePasswordSetup(rollno) {
  const [isPasswordSet, setIsPasswordSet] = useState(true);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [showSetPasswordModal, setShowSetPasswordModal] = useState(false);

  const checkPasswordStatus = useCallback(async () => {
    try {
      const passRes = await fetch(`/api/student/set-password?rollno=${rollno}`);
      if (passRes.ok) {
        const passData = await passRes.json();
        setIsPasswordSet(passData.isPasswordSet);
      }
    } catch (e) {
      console.error('Error checking password status', e);
    }
  }, [rollno]);

  useEffect(() => { 
    const id = setTimeout(() => {
      if (rollno) {
        checkPasswordStatus();
      }
    }, 0);
    return () => clearTimeout(id);
  }, [rollno, checkPasswordStatus]);

  const handlePasswordSave = async () => {
    if (newPassword !== confirmPassword) {
      toast.error('Passwords do not match');
      return false;
    }
    if (newPassword.length < 8 || !/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^a-zA-Z\d]).{8,}$/.test(newPassword)) {
      toast.error('Password must be at least 8 characters with uppercase, lowercase, number, and special character');
      return false;
    }
    setPasswordSaving(true);
    try {
      const res = await fetch('/api/student/set-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rollno, password: newPassword }),
      });
      const data = await res.json();
      if (res.ok) {
        toast.success('Password set successfully! Please use this for future logins.');
        setIsPasswordSet(true);
        setNewPassword('');
        setConfirmPassword('');
        setShowSetPasswordModal(false);
        return true;
      } else {
        toast.error(data.error || data.message || 'Unable to set password. Please try again.');
        return false;
      }
    } catch (_e) {
      toast.error('Unable to connect to the server. Please check your internet connection and try again.');
      return false;
    } finally {
      setPasswordSaving(false);
    }
  };

  return {
    isPasswordSet,
    newPassword,
    setNewPassword,
    confirmPassword,
    setConfirmPassword,
    passwordSaving,
    showSetPasswordModal,
    setShowSetPasswordModal,
    handlePasswordSave,
    checkPasswordStatus,
  };
}
