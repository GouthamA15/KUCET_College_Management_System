'use client';
import React, { useState, useEffect, useRef, forwardRef } from 'react';
import Image from 'next/image';
import toast from 'react-hot-toast';
import DatePicker from 'react-datepicker';
import 'react-datepicker/dist/react-datepicker.css';
import { parseDate, toMySQLDate, formatDate } from '@/lib/date';
import { getIntakeYear } from '@/lib/rollNumber';
import { COLLEGE_CONFIG } from '@/lib/college-config';
import { smoothScrollToTop } from '@/lib/scroll-utils';
import { safeJsonParse } from '@/lib/json-utils';
import { 
  PhotoGuidanceModal, 
  validateStudentPhotoFile 
} from '@/components/admission/StudentPhotoGuidance';
import { 
  SignatureGuidanceModal, 
  validateStudentSignatureFile 
} from '@/components/admission/StudentSignatureGuidance';
import { ApaarGuidanceModal } from '@/components/admission/ApaarGuidanceModal';
import TransparentSignaturePreview from '@/components/ui/TransparentSignaturePreview';
import { 
  CheckCircle2, 
  AlertCircle, 
  Loader2, 
  Mail, 
  RefreshCw, 
  HelpCircle,
  ArrowLeft,
  ArrowRight,
  FileText,
  User,
  GraduationCap,
  Home,
  Phone,
  ShieldCheck,
  Download
} from 'lucide-react';

const DatePickerInput = forwardRef(({ value, onClick, ...props }, ref) => (
  <input
    onClick={onClick}
    ref={ref}
    value={value ?? ''}
    {...props}
  />
));
DatePickerInput.displayName = 'DatePickerInput';

const AdmissionPage = () => {
    const [isReviewMode, setIsReviewMode] = useState(false);
    const [admissionYear, setAdmissionYear] = useState('');
    const [form, setForm] = useState({
        entrance_exam: 'TG EAPCET',
        branch: 'CSE',
        name: '',
        father_name: '',
        mother_name: '',
        exam_rank: '',
        area_status: 'Local',
        category: 'OC',
        sub_caste: '',
        seat_allotted_category: '',
        dob: '',
        gender: 'MALE',
        nationality: 'Indian',
        religion: '',
        mother_tongue: '',
        blood_group: '',
        ssc_marks: '',
        inter_diploma_marks: '',
        place_of_birth: '',
        father_occupation: '',
        annual_income: '',
        aadhaar_no: '',
        apaar_id: '',
        student_mobile: '',
        guardian_mobile: '',
        email: '',
        fee_reimbursement: 'NO',
        identification_mark_1: '',
        identification_mark_2: '',
        curr_house_no: '',
        curr_street: '',
        curr_apartment: '',
        curr_city: '',
        curr_state: '',
        curr_pincode: '',
        curr_country: 'India',
        perm_house_no: '',
        perm_street: '',
        perm_apartment: '',
        perm_city: '',
        perm_state: '',
        perm_pincode: '',
        perm_country: 'India',
        is_current_same_as_permanent: false,
        legal_consent: false,
    });

    const handleAddressChange = (field, value, isCurrent = true) => {
        setForm(prev => {
            const updated = { ...prev, [field]: value };
            if (isCurrent && prev.is_current_same_as_permanent) {
                const permField = field.replace('curr_', 'perm_');
                updated[permField] = value;
            }
            return updated;
        });
    };

    const handleCheckboxChange = (checked) => {
        setForm(prev => {
            const updated = {
                ...prev,
                is_current_same_as_permanent: checked
            };
            if (checked) {
                updated.perm_house_no = prev.curr_house_no;
                updated.perm_street = prev.curr_street;
                updated.perm_apartment = prev.curr_apartment;
                updated.perm_city = prev.curr_city;
                updated.perm_state = prev.curr_state;
                updated.perm_pincode = prev.curr_pincode;
                updated.perm_country = prev.curr_country;
            }
            return updated;
        });
    };
    const [files, setFiles] = useState({ pfp: null, signature: null });
    const [sigManuallyRotated, setSigManuallyRotated] = useState(false);
    const [isPhotoGuidanceModalOpen, setIsPhotoGuidanceModalOpen] = useState(false);
    const [isSignatureGuidanceModalOpen, setIsSignatureGuidanceModalOpen] = useState(false);
    const [isApaarGuidanceModalOpen, setIsApaarGuidanceModalOpen] = useState(false);
    const pfpInputRef = useRef(null);
    const sigInputRef = useRef(null);
    const [loading, setLoading] = useState(false);
    const [submitted, setSubmitted] = useState(false);
    const [downloadingReport, setDownloadingReport] = useState(false);
    const [hasDownloadedReport, setHasDownloadedReport] = useState(false);
    const [submittedDraftId, setSubmittedDraftId] = useState(null);
    const downloadingRef = useRef(false);
    const submittingRef = useRef(false);
    const [_annualIncomeDisplay, _setAnnualIncomeDisplay] = useState('');

    const [emailState, setEmailState] = useState({
        status: 'IDLE', // 'IDLE' | 'SENDING' | 'SENT' | 'VERIFYING' | 'VERIFIED'
        otp: '',
        verificationToken: '',
        error: '',
        cooldown: 0,
        maskedEmail: ''
    });

    // Cooldown countdown effect
    useEffect(() => {
        if (emailState.cooldown > 0) {
            const timer = setTimeout(() => {
                setEmailState(prev => ({ ...prev, cooldown: prev.cooldown - 1 }));
            }, 1000);
            return () => clearTimeout(timer);
        }
    }, [emailState.cooldown]);

    const handleEmailChange = (newEmail) => {
        setForm(prev => ({ ...prev, email: newEmail }));
        if (emailState.status !== 'IDLE') {
            setEmailState({
                status: 'IDLE',
                otp: '',
                verificationToken: '',
                error: '',
                cooldown: 0,
                maskedEmail: ''
            });
        }
    };

    const handleSendOtp = async () => {
        const cleanEmail = form.email?.trim().toLowerCase();
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!cleanEmail || !emailRegex.test(cleanEmail)) {
            setEmailState(prev => ({ ...prev, error: 'Please enter a valid email address first.' }));
            toast.error('Please enter a valid email address first.');
            return;
        }

        setEmailState(prev => ({ ...prev, status: 'SENDING', error: '' }));
        try {
            const res = await fetch('/api/public/admission/email/send-otp', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: cleanEmail }),
            });
            const data = await res.json();
            if (!res.ok || !data.success) {
                throw new Error(data.error || data.message || 'Failed to send verification code.');
            }
            setEmailState(prev => ({
                ...prev,
                status: 'SENT',
                cooldown: 60,
                error: '',
                maskedEmail: data.maskedEmail || cleanEmail,
                otp: data.devOtp ? String(data.devOtp) : prev.otp,
            }));
            if (data.devOtp) {
                toast.success(`Localhost Dev Mode OTP: ${data.devOtp}`, { duration: 8000 });
            } else {
                toast.success('Verification code sent to your email!');
            }
        } catch (err) {
            setEmailState(prev => ({ ...prev, status: 'IDLE', error: err.message }));
            toast.error(err.message);
        }
    };

    const handleVerifyOtp = async () => {
        const cleanOtp = emailState.otp?.trim();
        if (!cleanOtp || cleanOtp.length !== 6) {
            setEmailState(prev => ({ ...prev, error: 'Please enter the 6-digit verification code.' }));
            return;
        }

        setEmailState(prev => ({ ...prev, status: 'VERIFYING', error: '' }));
        try {
            const res = await fetch('/api/public/admission/email/verify-otp', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    email: form.email?.trim().toLowerCase(),
                    otp: cleanOtp
                }),
            });
            const data = await res.json();
            if (!res.ok || !data.success) {
                throw new Error(data.error || data.message || 'Invalid or expired verification code.');
            }
            setEmailState(prev => ({
                ...prev,
                status: 'VERIFIED',
                verificationToken: data.verificationToken,
                error: '',
            }));
            toast.success('Email verified successfully!');
        } catch (err) {
            setEmailState(prev => ({ ...prev, status: 'SENT', error: err.message }));
            toast.error(err.message);
        }
    };

    const initialNameRef = useRef(form.name);

    // Persistence: Detect saved draft on mount
    useEffect(() => {
        const savedDraft = localStorage.getItem('admission_form_draft');
        if (savedDraft) {
            const draftObj = safeJsonParse(savedDraft, null);
            if (draftObj) {
                const { form: savedForm, admissionYear: savedYear, files: savedFiles } = draftObj;
                // Only prompt if the current form is essentially empty (to avoid annoying active users)
                if (!initialNameRef.current && savedForm?.name) {
                    toast((t) => (
                        <div className="flex flex-col gap-2 p-1">
                            <p className="text-sm font-bold text-indigo-900">Restore Unsaved Progress?</p>
                            <p className="text-xs text-gray-600">We found an incomplete application from your previous session.</p>
                            <div className="flex items-center gap-3 mt-1">
                                <button 
                                    onClick={() => {
                                        setForm(savedForm);
                                        if (savedYear) setAdmissionYear(savedYear);
                                        if (savedFiles && (savedFiles.pfp || savedFiles.signature)) {
                                            setFiles({
                                                pfp: savedFiles.pfp || null,
                                                signature: savedFiles.signature || null,
                                            });
                                        }
                                        toast.dismiss(t.id);
                                        toast.success('Progress restored successfully!');
                                    }}
                                    className="bg-indigo-600 text-white px-4 py-1.5 rounded text-xs font-black uppercase tracking-wider shadow-sm hover:bg-indigo-700 transition-colors"
                                >
                                    Restore
                                </button>
                                <button 
                                    onClick={() => {
                                        localStorage.removeItem('admission_form_draft');
                                        toast.dismiss(t.id);
                                    }}
                                    className="text-gray-400 hover:text-red-500 text-[10px] font-bold uppercase tracking-widest transition-colors"
                                >
                                    Discard Draft
                                </button>
                            </div>
                        </div>
                    ), { 
                        duration: 15000, 
                        position: 'top-center',
                        style: {
                            border: '2px solid #e0e7ff',
                            padding: '12px',
                            color: '#1e1b4b',
                            maxWidth: '350px'
                        }
                    });
                }
            }
        }
    }, []);

    // Persistence: Debounced save to localStorage with quota protection
    useEffect(() => {
        const timeoutId = setTimeout(() => {
            // Only save if there's significant data and form isn't submitted
            const hasData = form.name || form.father_name || form.student_mobile || form.email || files.pfp || files.signature;
            if (!submitted && hasData) {
                try {
                    localStorage.setItem('admission_form_draft', JSON.stringify({ form, admissionYear, files }));
                } catch (_quotaError) {
                    // Browser storage quota exceeded due to large base64 images; persist text data reliably
                    try {
                        localStorage.setItem('admission_form_draft', JSON.stringify({ form, admissionYear, files: { pfp: null, signature: null } }));
                    } catch {
                        // Silent fallback
                    }
                }
            }
        }, 1500);
        return () => clearTimeout(timeoutId);
    }, [form, admissionYear, files, submitted]);

    useEffect(() => {
        const id = setTimeout(() => {
            const year = getIntakeYear();
            if (form.entrance_exam === 'TG EAPCET') {
                setAdmissionYear(`${year}-${year + 4}`);
            } else if (form.entrance_exam === 'TG ECET') {
                setAdmissionYear(`${year}-${year + 3}`);
            }
        }, 0);

        return () => clearTimeout(id);
    }, [form.entrance_exam]);

    const formatAadhaar = (val) => {
        const digits = val.replace(/\D/g, '').slice(0, 12);
        return digits.replace(/(\d{4})(?=\d)/g, '$1 ').trim();
    };

    const formatApaar = (val) => {
        const digits = (val || '').replace(/\D/g, '').slice(0, 12);
        return digits.replace(/(\d{4})(?=\d)/g, '$1 ').trim();
    };

    const handleFileChange = async (e, type) => {
        const file = e.target.files?.[0];
        if (!file) return;

        if (type === 'pfp') {
            const validation = await validateStudentPhotoFile(file);
            if (!validation.valid) {
                toast.error(validation.error || 'Invalid photograph file.');
                if (pfpInputRef.current) pfpInputRef.current.value = '';
                e.target.value = '';
                return;
            }

            let processedFile = file;
            try {
                const { compressImage } = await import('@/lib/image-compressor');
                processedFile = await compressImage(file, 1200, 1200, 0.6);
            } catch (err) {
                console.error('Image compression failed:', err);
            }

            if (processedFile.size > 1 * 1024 * 1024) {
                toast.error('Photograph exceeds 1MB limit. Please choose a smaller photo.');
                if (pfpInputRef.current) pfpInputRef.current.value = '';
                e.target.value = '';
                return;
            }

            const reader = new FileReader();
            reader.onloadend = () => {
                setFiles(prev => ({ ...prev, pfp: reader.result }));
                toast.success('Photograph uploaded successfully!');
            };
            reader.readAsDataURL(processedFile);
        } else if (type === 'signature') {
            const validation = await validateStudentSignatureFile(file);
            if (!validation.valid) {
                toast.error(validation.error || 'Invalid signature file.');
                if (sigInputRef.current) sigInputRef.current.value = '';
                e.target.value = '';
                return;
            }

            if (validation.warning) {
                toast(validation.warning, { icon: '⚠️', duration: 6000 });
            }

            let processedFile = file;
            try {
                const { compressImage } = await import('@/lib/image-compressor');
                processedFile = await compressImage(file, 1200, 1200, 0.6);
            } catch (err) {
                console.error('Signature compression failed:', err);
            }

            if (processedFile.size > 1 * 1024 * 1024) {
                toast.error('Signature exceeds 1MB limit. Please choose a smaller signature.');
                if (sigInputRef.current) sigInputRef.current.value = '';
                e.target.value = '';
                return;
            }

            const reader = new FileReader();
            reader.onloadend = () => {
                setSigManuallyRotated(false);
                setFiles(prev => ({ ...prev, signature: reader.result }));
                toast.success('Signature uploaded successfully!');
            };
            reader.readAsDataURL(processedFile);
        }
    };

    const handleProceedToReview = (e) => {
        if (e) e.preventDefault();

        if (!files.pfp || !files.signature) {
            toast.error('Photograph and Signature are both required.');
            return;
        }

        if (!form.dob) {
            toast.error('Date of Birth is required.');
            return;
        }

        if (!form.name || form.name.trim() === '') {
            toast.error('Student Name is required.');
            return;
        }

        if (!form.legal_consent) {
            toast.error('You must agree to the Terms & Conditions and Privacy Policy to proceed.');
            return;
        }

        if (form.student_mobile && form.guardian_mobile && form.student_mobile === form.guardian_mobile) {
            toast.error('Student Mobile Number and Father / Guardian Mobile Number cannot be the same.');
            return;
        }

        if (form.inter_diploma_marks) {
            const num = parseFloat(form.inter_diploma_marks);
            if (isNaN(num) || num < 0 || num > 1000) {
                toast.error('Intermediate/Diploma marks must be between 0 and 1000.');
                return;
            }
        }

        if (emailState.status !== 'VERIFIED' || !emailState.verificationToken) {
            toast.error('Please verify your email address before reviewing and submitting the application.');
            const emailElem = document.getElementById('email');
            if (emailElem) {
                emailElem.scrollIntoView({ behavior: 'smooth', block: 'center' });
                emailElem.focus();
            }
            return;
        }

        setHasDownloadedReport(false);
        setIsReviewMode(true);
        smoothScrollToTop({ behavior: 'smooth' });
    };

    const formatAddressFromFields = (house, apt, street, city, state, pin, country) => {
        return [house, apt, street, city, state, pin, country].map(v => String(v || '').trim()).filter(Boolean).join(', ');
    };

    const contact_address_str = formatAddressFromFields(
        form.curr_house_no, form.curr_apartment, form.curr_street, form.curr_city, form.curr_state, form.curr_pincode, form.curr_country
    );
    const permanent_address_str = formatAddressFromFields(
        form.perm_house_no, form.perm_apartment, form.perm_street, form.perm_city, form.perm_state, form.perm_pincode, form.perm_country
    );

    const handleDownloadReport = async (draftIdOverride = null) => {
        if (downloadingReport || downloadingRef.current) return;
        downloadingRef.current = true;
        setDownloadingReport(true);
        const toastId = toast.loading('Generating your Admission Report PDF...');

        try {
            let resolvedDraftId = draftIdOverride || submittedDraftId || null;

            // Allocate and persist the authoritative student_admission_drafts.id before generating
            // the first pre-submission report so `No.: APP-<id>` matches the final confirmation ID.
            if (!resolvedDraftId) {
                const allocPayload = {
                    ...form,
                    email: form.email.trim().toLowerCase(),
                    verification_token: emailState.verificationToken,
                    aadhaar_no: form.aadhaar_no.replace(/\s/g, ''),
                    apaar_id: form.apaar_id ? form.apaar_id.replace(/\s/g, '') : undefined,
                    annual_income: form.annual_income,
                    admission_year: admissionYear,
                    pfp: files.pfp,
                    signature: files.signature,
                    contact_address: contact_address_str,
                    permanent_address: permanent_address_str,
                    is_final_submit: false,
                };
                const allocRes = await fetch('/api/public/admission', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(allocPayload),
                });
                const allocData = await allocRes.json();
                if (!allocRes.ok || !allocData?.draftId) {
                    throw new Error(allocData?.error || 'Failed to allocate Application Reference ID.');
                }
                resolvedDraftId = allocData.draftId;
                setSubmittedDraftId(resolvedDraftId);
            }

            const payload = {
                ...form,
                admission_year: admissionYear,
                pfp: files.pfp,
                signature: files.signature,
                contact_address: contact_address_str,
                permanent_address: permanent_address_str,
                draftId: resolvedDraftId,
            };

            const res = await fetch('/api/public/admission/report/pdf', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });

            if (!res.ok) {
                let errMsg = 'Failed to generate admission report PDF.';
                try {
                    const errJson = await res.json();
                    if (errJson?.error) errMsg = errJson.error;
                } catch {
                    // ignore non-json error
                }
                throw new Error(errMsg);
            }

            const contentType = (res.headers.get('content-type') || '').toLowerCase();
            if (!contentType.includes('application/pdf')) {
                throw new Error('Server returned an unexpected non-PDF response.');
            }

            const blob = await res.blob();
            if (!blob || blob.size < 5) {
                throw new Error('Generated Admission Report PDF was empty.');
            }
            const headerBytes = new Uint8Array(await blob.slice(0, 5).arrayBuffer());
            const headerStr = String.fromCharCode(...headerBytes);
            if (headerStr !== '%PDF-') {
                throw new Error('Generated file is not a valid PDF document.');
            }

            const safeName = (form.name || 'STUDENT')
                .trim()
                .replace(/[^a-zA-Z0-9_-]+/g, '_')
                .replace(/^_+|_+$/g, '')
                .slice(0, 40) || 'STUDENT';
            const filename = `KUCET_Admission_Report_${safeName}.pdf`;

            const url = window.URL.createObjectURL(blob);
            const isIos = typeof navigator !== 'undefined' && /iPad|iPhone|iPod/.test(navigator.userAgent);
            if (isIos) {
                window.open(url, '_blank', 'noopener,noreferrer');
            } else {
                const link = document.createElement('a');
                link.href = url;
                link.download = filename;
                link.rel = 'noopener noreferrer';
                document.body.appendChild(link);
                link.click();
                link.remove();
            }
            setTimeout(() => window.URL.revokeObjectURL(url), 5000);

            setHasDownloadedReport(true);
            toast.success('Admission Report downloaded! You can now confirm & submit.', { id: toastId });
        } catch (error) {
            toast.error(error.message || 'Failed to download report.', { id: toastId });
        } finally {
            downloadingRef.current = false;
            setDownloadingReport(false);
        }
    };

    const handleFinalSubmit = async () => {
        if (loading || submittingRef.current || !hasDownloadedReport) return; // Prevent double submission or submit before report download
        submittingRef.current = true;
        setLoading(true);
        const toastId = toast.loading('Submitting application...');

        const payload = {
            ...form,
            email: form.email.trim().toLowerCase(),
            verification_token: emailState.verificationToken,
            aadhaar_no: form.aadhaar_no.replace(/\s/g, ''),
            apaar_id: form.apaar_id ? form.apaar_id.replace(/\s/g, '') : undefined,
            annual_income: form.annual_income,
            admission_year: admissionYear,
            pfp: files.pfp,
            signature: files.signature,
            contact_address: contact_address_str,
            permanent_address: permanent_address_str,
            draftId: submittedDraftId || undefined,
            is_final_submit: true,
        };

        try {
            const res = await fetch('/api/public/admission', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Submission failed.');
            toast.success('Application Submitted Successfully!', { id: toastId });
            localStorage.removeItem('admission_form_draft');
            setSubmittedDraftId(data?.draftId || null);
            setSubmitted(true);
            setIsReviewMode(false);
            smoothScrollToTop({ behavior: 'smooth' });
        } catch (error) {
            toast.error(error.message, { id: toastId });
        } finally {
            submittingRef.current = false;
            setLoading(false);
        }
    };

    const renderReviewField = (label, value) => (
        <div className="bg-gray-50/80 p-3 rounded-lg border border-gray-100">
            <dt className="text-[11px] font-bold text-gray-500 uppercase tracking-wider mb-0.5">{label}</dt>
            <dd className="text-sm font-semibold text-gray-900 break-words">
                {value !== undefined && value !== null && String(value).trim() !== '' ? String(value) : '—'}
            </dd>
        </div>
    );

    const inputClasses = "mt-1 block w-full px-4 py-3 bg-gray-50/50 border border-gray-200 rounded-lg shadow-sm focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 focus:bg-white text-gray-900 text-sm transition-all duration-200 placeholder:text-gray-400";
    const labelClasses = "block text-xs font-semibold tracking-wide text-gray-600 uppercase mb-1.5";

    if (submitted) {
        return (
            <>
            <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
                <div className="max-w-md w-full bg-white rounded-xl shadow-2xl p-4 sm:p-8 text-center border-t-8 border-green-500">
                    <div className="w-20 h-20 bg-green-100 text-green-600 rounded-full flex items-center justify-center mx-auto text-4xl mb-6">✓</div>
                    <h2 className="text-3xl font-bold text-gray-900 mb-2">Success!</h2>
                    <p className="text-gray-600 mb-4">Your admission request has been submitted. The administration will verify your details and contact you for further steps.</p>
                    {submittedDraftId && (
                        <div className="mb-6 p-3 bg-indigo-50 border border-indigo-200 rounded-lg">
                            <p className="text-xs font-semibold text-indigo-600 uppercase tracking-wider">Application Reference ID</p>
                            <p className="text-xl font-black text-indigo-900 font-mono mt-0.5">APP-{submittedDraftId}</p>
                            <p className="text-[11px] text-indigo-700 mt-1">Please note this ID for future reference and office verification.</p>
                        </div>
                    )}
                    <div className="space-y-3">
                        <button
                            type="button"
                            onClick={() => handleDownloadReport(submittedDraftId)}
                            disabled={downloadingReport}
                            className="w-full bg-emerald-600 text-white font-bold py-3 rounded-lg hover:bg-emerald-700 transition-colors inline-flex items-center justify-center gap-2 disabled:bg-slate-300 cursor-pointer"
                        >
                            {downloadingReport ? (
                                <>
                                    <Loader2 className="w-4 h-4 animate-spin" />
                                    Generating Report...
                                </>
                            ) : (
                                <>
                                    <Download className="w-4 h-4" />
                                    Download Admission Report (PDF)
                                </>
                            )}
                        </button>
                        <button onClick={() => window.location.reload()} className="w-full bg-indigo-600 text-white font-bold py-3 rounded-lg hover:bg-indigo-700 transition-colors cursor-pointer">Submit Another Form</button>
                    </div>
                </div>
            </div>
            </>
        );
    }

    if (isReviewMode) {
        return (
            <div className="min-h-screen bg-slate-50/70 pb-20 pt-6">
                <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
                    {/* Header */}
                    <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 sm:p-8 mb-6">
                        <div className="flex flex-col sm:flex-row items-center justify-between gap-4 border-b border-slate-100 pb-6">
                            <div className="flex items-center gap-4">
                                <Image
                                    src="/assets/ku-college-logo.png"
                                    alt="College Crest"
                                    width={64}
                                    height={64}
                                    className="w-16 h-16 object-contain"
                                    priority
                                />
                                <div>
                                    <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
                                        Application Review & Confirmation
                                    </h1>
                                    <p className="text-xs sm:text-sm font-semibold text-slate-500">
                                        Admission into B.Tech • Academic Year {admissionYear || '—'}
                                    </p>
                                </div>
                            </div>
                            <span className="px-3 py-1.5 bg-indigo-50 border border-indigo-200 text-indigo-700 text-xs font-black uppercase tracking-wider rounded-full">
                                Step 2 of 2: Review
                            </span>
                        </div>

                        {/* Notice Banner */}
                        <div className="mt-6 p-4 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-3">
                            <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                            <div className="text-xs sm:text-sm text-amber-800 leading-relaxed">
                                <span className="font-bold">Please verify all information carefully.</span> Once you click <strong>Confirm & Submit Application</strong>, your application will be permanently recorded for administrative verification. If you need to make changes, click <strong>Edit Information</strong> below.
                            </div>
                        </div>
                    </div>

                    {/* Review Sections */}
                    <div className="space-y-6">
                        {/* 1. Academic & Admission Information */}
                        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
                            <div className="flex items-center gap-2 mb-4 border-b border-slate-100 pb-3">
                                <GraduationCap className="w-5 h-5 text-indigo-600" />
                                <h2 className="text-sm font-black text-slate-800 uppercase tracking-wider">1. Academic & Admission Allotment</h2>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                                {renderReviewField('Entrance Exam', form.entrance_exam)}
                                {renderReviewField('Allotted Branch', form.branch)}
                                {renderReviewField('Entrance Exam Rank', form.exam_rank)}
                                {renderReviewField('Seat Allotted Category', form.seat_allotted_category)}
                                {renderReviewField('Caste / Social Category', form.category)}
                                {renderReviewField('Sub Caste', form.sub_caste)}
                                {renderReviewField('Area Status', form.area_status)}
                                {renderReviewField('SSC Marks / CGPA', form.ssc_marks)}
                                {renderReviewField('Inter / Diploma Marks', form.inter_diploma_marks)}
                                {renderReviewField('Fee Reimbursement', form.fee_reimbursement)}
                            </div>
                        </div>

                        {/* 2. Personal & Identification Details */}
                        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
                            <div className="flex items-center gap-2 mb-4 border-b border-slate-100 pb-3">
                                <User className="w-5 h-5 text-indigo-600" />
                                <h2 className="text-sm font-black text-slate-800 uppercase tracking-wider">2. Personal & Identification Details</h2>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                                {renderReviewField('Student Full Name', form.name)}
                                {renderReviewField('Date of Birth (DD-MM-YYYY)', formatDate(form.dob, '—'))}
                                {renderReviewField('Gender', form.gender)}
                                {renderReviewField('Blood Group', form.blood_group)}
                                {renderReviewField('Nationality', form.nationality)}
                                {renderReviewField('Religion', form.religion)}
                                {renderReviewField('Mother Tongue', form.mother_tongue)}
                                {renderReviewField('Place of Birth', form.place_of_birth)}
                                {renderReviewField('Aadhaar Number', form.aadhaar_no ? form.aadhaar_no.replace(/\s/g, '').replace(/(\d{4})/g, '$1 ').trim() : '—')}
                                {renderReviewField('APAAR / ABC ID', form.apaar_id || '—')}
                                {renderReviewField('Identification Mark 1', form.identification_mark_1)}
                                {renderReviewField('Identification Mark 2', form.identification_mark_2)}
                            </div>
                        </div>

                        {/* 3. Parent / Guardian & Family Information */}
                        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
                            <div className="flex items-center gap-2 mb-4 border-b border-slate-100 pb-3">
                                <Home className="w-5 h-5 text-indigo-600" />
                                <h2 className="text-sm font-black text-slate-800 uppercase tracking-wider">3. Parent / Guardian & Family Details</h2>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                                {renderReviewField("Father's / Guardian's Name", form.father_name)}
                                {renderReviewField("Mother's Name", form.mother_name)}
                                {renderReviewField("Father's / Guardian's Occupation", form.father_occupation)}
                                {renderReviewField('Annual Family Income (₹)', form.annual_income ? `₹ ${Number(form.annual_income).toLocaleString('en-IN')}` : '—')}
                            </div>
                        </div>

                        {/* 4. Contact Information */}
                        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
                            <div className="flex items-center gap-2 mb-4 border-b border-slate-100 pb-3">
                                <Phone className="w-5 h-5 text-indigo-600" />
                                <h2 className="text-sm font-black text-slate-800 uppercase tracking-wider">4. Contact & Communication Details</h2>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                                <div className="bg-gray-50/80 p-3 rounded-lg border border-gray-100">
                                    <dt className="text-[11px] font-bold text-gray-500 uppercase tracking-wider mb-0.5">Email Address</dt>
                                    <dd className="text-sm font-semibold text-gray-900 break-words flex items-center gap-1.5">
                                        <span>{form.email || '—'}</span>
                                        {emailState.status === 'VERIFIED' && (
                                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-green-100 text-green-700">
                                                <CheckCircle2 className="w-3 h-3 text-green-600" /> Verified
                                            </span>
                                        )}
                                    </dd>
                                </div>
                                {renderReviewField('Student Mobile Number', form.student_mobile)}
                                {renderReviewField('Father / Guardian Mobile', form.guardian_mobile)}
                            </div>
                        </div>

                        {/* 5. Addresses */}
                        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
                            <div className="flex items-center gap-2 mb-4 border-b border-slate-100 pb-3">
                                <Home className="w-5 h-5 text-indigo-600" />
                                <h2 className="text-sm font-black text-slate-800 uppercase tracking-wider">5. Address Details</h2>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div className="bg-gray-50/80 p-3.5 rounded-lg border border-gray-100">
                                    <dt className="text-[11px] font-bold text-gray-500 uppercase tracking-wider mb-1">Permanent Residential Address</dt>
                                    <dd className="text-xs sm:text-sm font-medium text-gray-800 leading-relaxed break-words">{permanent_address_str || '—'}</dd>
                                </div>
                                <div className="bg-gray-50/80 p-3.5 rounded-lg border border-gray-100">
                                    <dt className="text-[11px] font-bold text-gray-500 uppercase tracking-wider mb-1">Present / Communication Address</dt>
                                    <dd className="text-xs sm:text-sm font-medium text-gray-800 leading-relaxed break-words">
                                        {form.is_current_same_as_permanent ? 'Same as Permanent Address' : (contact_address_str || '—')}
                                    </dd>
                                </div>
                            </div>
                        </div>

                        {/* 6. Uploaded Documents Preview */}
                        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
                            <div className="flex items-center gap-2 mb-4 border-b border-slate-100 pb-3">
                                <FileText className="w-5 h-5 text-indigo-600" />
                                <h2 className="text-sm font-black text-slate-800 uppercase tracking-wider">6. Uploaded Photograph & Signature Previews</h2>
                            </div>
                            <div className="flex flex-col sm:flex-row items-center justify-around gap-6 p-4 bg-slate-50 rounded-xl border border-slate-200">
                                <div className="flex flex-col items-center">
                                    <span className="text-xs font-bold text-slate-600 uppercase mb-2">Student Photograph</span>
                                    <div className="w-32 h-40 border-2 border-indigo-200 rounded-lg overflow-hidden bg-white shadow-sm flex items-center justify-center">
                                        {files.pfp ? (
                                            /* eslint-disable-next-line @next/next/no-img-element */
                                            <img src={files.pfp} alt="Photograph Preview" className="w-full h-full object-cover" />
                                        ) : (
                                            <span className="text-xs text-red-500 font-bold">Missing</span>
                                        )}
                                    </div>
                                </div>
                                <div className="flex flex-col items-center">
                                    <span className="text-xs font-bold text-slate-600 uppercase mb-2">Student Signature</span>
                                    <div className="w-56 h-24 border-2 border-indigo-200 rounded-lg overflow-hidden bg-white shadow-sm flex items-center justify-center p-2">
                                        {files.signature ? (
                                            /* eslint-disable-next-line @next/next/no-img-element */
                                            <img src={files.signature} alt="Signature Preview" className="max-w-full max-h-full object-contain" />
                                        ) : (
                                            <span className="text-xs text-red-500 font-bold">Missing</span>
                                        )}
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* 7. Declaration & Consent */}
                        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6">
                            <div className="flex items-center gap-2 mb-3">
                                <ShieldCheck className="w-5 h-5 text-green-600" />
                                <h2 className="text-sm font-black text-slate-800 uppercase tracking-wider">7. Declaration & Legal Consent</h2>
                            </div>
                            <div className="p-3.5 bg-green-50/70 border border-green-200 rounded-lg text-xs text-green-900 leading-relaxed flex items-start gap-2">
                                <CheckCircle2 className="w-4 h-4 text-green-600 shrink-0 mt-0.5" />
                                <div>
                                    Applicant has agreed to the Terms & Conditions, Privacy Policy, and verified all information provided is accurate and truthful.
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* 8. Mandatory Report Download Before Final Submit */}
                    <div className={`mt-6 rounded-2xl shadow-sm border p-6 transition-colors ${hasDownloadedReport ? 'bg-emerald-50/70 border-emerald-200' : 'bg-indigo-50/70 border-indigo-200'}`}>
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                            <div className="space-y-1">
                                <div className="flex items-center gap-2">
                                    <FileText className={`w-5 h-5 ${hasDownloadedReport ? 'text-emerald-600' : 'text-indigo-600'}`} />
                                    <h2 className="text-sm font-black text-slate-900 uppercase tracking-wider">
                                        Official Admission Report (PDF)
                                    </h2>
                                    {hasDownloadedReport && (
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                                            <CheckCircle2 className="w-3.5 h-3.5" />
                                            Downloaded
                                        </span>
                                    )}
                                </div>
                                <p className="text-xs sm:text-sm text-slate-700 leading-relaxed">
                                    {hasDownloadedReport
                                        ? 'Your 1-page printable Admission Report PDF has been downloaded. Keep a printout to submit at the college office, and click "Confirm & Submit Application" below.'
                                        : 'You must download your 1-page printable Admission Report PDF before confirming submission. You will need a printout of this report for college office verification.'}
                                </p>
                            </div>

                            <button
                                type="button"
                                onClick={() => handleDownloadReport()}
                                disabled={downloadingReport}
                                className={`shrink-0 px-6 py-3 rounded-xl text-sm font-black uppercase tracking-wider shadow-md hover:shadow-lg transition-all duration-200 inline-flex items-center justify-center gap-2 cursor-pointer disabled:bg-slate-300 disabled:cursor-not-allowed ${
                                    hasDownloadedReport
                                        ? 'bg-white border-2 border-emerald-600 text-emerald-700 hover:bg-emerald-50'
                                        : 'bg-indigo-600 hover:bg-indigo-700 text-white'
                                }`}
                            >
                                {downloadingReport ? (
                                    <>
                                        <Loader2 className="w-4 h-4 animate-spin" />
                                        Generating PDF...
                                    </>
                                ) : (
                                    <>
                                        <Download className="w-4 h-4" />
                                        {hasDownloadedReport ? 'Download Report Again' : 'Download Report'}
                                    </>
                                )}
                            </button>
                        </div>
                    </div>

                    {/* Bottom Action Controls */}
                    <div className="mt-6 flex flex-col sm:flex-row items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
                        <button
                            type="button"
                            onClick={() => {
                                setHasDownloadedReport(false);
                                setIsReviewMode(false);
                                smoothScrollToTop({ behavior: 'smooth' });
                            }}
                            className="w-full sm:w-auto px-6 py-3 border-2 border-slate-300 text-slate-700 hover:bg-slate-100 rounded-xl text-sm font-bold uppercase tracking-wider transition-colors inline-flex items-center justify-center gap-2 cursor-pointer"
                        >
                            <ArrowLeft className="w-4 h-4" />
                            Edit Information
                        </button>

                        <div className="w-full sm:w-auto flex flex-col items-stretch sm:items-end gap-1.5">
                            <button
                                type="button"
                                onClick={handleFinalSubmit}
                                disabled={loading || !hasDownloadedReport}
                                title={!hasDownloadedReport ? 'Please download your Admission Report PDF first' : undefined}
                                className="w-full sm:w-auto px-8 py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-sm font-black uppercase tracking-wider shadow-lg hover:shadow-xl transition-all duration-200 inline-flex items-center justify-center gap-2 disabled:bg-slate-300 disabled:text-slate-500 disabled:shadow-none disabled:cursor-not-allowed cursor-pointer"
                            >
                                {loading ? (
                                    <>
                                        <Loader2 className="w-5 h-5 animate-spin" />
                                        Submitting Application...
                                    </>
                                ) : (
                                    <>
                                        <CheckCircle2 className="w-5 h-5" />
                                        Confirm & Submit Application
                                    </>
                                )}
                            </button>
                            {!hasDownloadedReport && (
                                <span className="text-[11px] font-semibold text-amber-700 text-center sm:text-right">
                                    Download the Admission Report PDF above to unlock submission.
                                </span>
                            )}
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <>
        <div className="min-h-screen bg-white md:bg-gray-50 md:py-12 md:px-8">
            <div className="max-w-6xl mx-auto bg-white md:shadow-2xl md:rounded-2xl overflow-hidden md:border md:border-gray-200 pb-16 md:pb-0">
            
            {/* Formal Header - Full Page Width */}
            <div className="relative border-b border-gray-200 bg-white">
                <div className="absolute top-0 left-0 w-full h-1.5 bg-gradient-to-r from-blue-600 via-indigo-500 to-purple-600"></div>
                <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-8 lg:py-10">
                    <div className="flex flex-row items-center justify-between gap-3 sm:gap-6 lg:gap-10">
                        <div className="w-14 h-14 sm:w-24 sm:h-24 lg:w-32 lg:h-32 shrink-0 flex items-center justify-center">
                            <Image src="/assets/ku-logo.png" alt="University Logo" width={128} height={128} className="w-full h-full object-contain" priority />
                        </div>
                        <div className="flex-1 text-center">
                            <h2 className="text-[14px] sm:text-[20px] lg:text-3xl font-black text-gray-900 tracking-tight sm:tracking-wide leading-tight uppercase">
                                Kakatiya University College of Engineering and Technology
                            </h2>
                            <p className="text-[11px] sm:text-sm lg:text-lg text-gray-600 font-medium mt-1 sm:mt-2">Warangal, Telangana - 506009</p>
                        </div>
                        <div className="w-14 h-14 sm:w-24 sm:h-24 lg:w-32 lg:h-32 shrink-0 flex items-center justify-center">
                            <Image src="/assets/Naac_A+.png" alt="NAAC Logo" width={128} height={128} className="w-full h-full object-contain" priority />
                        </div>
                    </div>
                    
                    <div className="mt-5 sm:mt-8 text-center">
                        <h1 className="text-[13px] sm:text-lg lg:text-2xl font-black text-gray-900 uppercase tracking-tight sm:tracking-wide whitespace-nowrap overflow-hidden text-ellipsis px-2">
                            For Admission Into B.TECH: <span className="text-indigo-600">{admissionYear}</span>
                        </h1>
                        <p className="text-[10px] sm:text-xs lg:text-sm font-semibold text-gray-600 mt-2 bg-gray-50 border border-gray-200 inline-block px-3 sm:px-4 py-1 sm:py-1.5 rounded-full shadow-sm">
                            Available Branches: CSE, CSD, ECE, EEE, CIVIL, IT, MECH
                        </p>
                    </div>
                </div>
            </div>

            <main className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 sm:pt-12">
                <form onSubmit={handleProceedToReview} className="space-y-10">
                    
                    {/* Top Upload Section */}
                    <div className="flex flex-col md:flex-row justify-between items-start gap-8 bg-gray-50 p-6 rounded-lg border border-gray-200">
                        <div className="w-full md:w-auto">
                            <label className={labelClasses + " mb-2"}>Photograph <span className="text-red-500">*</span></label>
                            <div className="flex flex-col items-center">
                                <div 
                                    onClick={() => setIsPhotoGuidanceModalOpen(true)}
                                    className="w-32 h-40 border-2 border-dashed border-indigo-200 hover:border-indigo-400 bg-white flex items-center justify-center overflow-hidden mb-3 rounded-lg transition-colors cursor-pointer"
                                    role="button"
                                    tabIndex={0}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter' || e.key === ' ') {
                                            e.preventDefault();
                                            setIsPhotoGuidanceModalOpen(true);
                                        }
                                    }}
                                    aria-label={files.pfp ? 'Change Student Photo' : 'Upload Student Photo'}
                                >
                                    {files.pfp ? (
                                        <Image 
                                            onError={(e) => { e.currentTarget.style.display = 'none'; }} 
                                            src={files.pfp} 
                                            alt="Student Photo" 
                                            className="w-full h-full object-cover" 
                                            width={128} 
                                            height={160} 
                                            unoptimized 
                                        />
                                    ) : (
                                        <span className="text-[10px] text-gray-400 uppercase font-bold text-center p-2">Student Photo</span>
                                    )}
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setIsPhotoGuidanceModalOpen(true)}
                                    className="cursor-pointer bg-white border border-indigo-200 hover:border-indigo-400 hover:bg-indigo-50 text-indigo-700 text-xs font-bold py-2 px-4 rounded-lg shadow-sm transition-all duration-200 ease-in-out flex items-center justify-center gap-2 w-full max-w-[160px]"
                                    aria-label={files.pfp ? 'Change Photo' : 'Upload Photo'}
                                >
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"></path></svg>
                                    {files.pfp ? 'Change Photo' : 'Upload Photo'}
                                </button>
                                {files.pfp && (
                                    <button
                                        type="button"
                                        onClick={async () => {
                                            try {
                                                const { rotateImageDataUrl } = await import('@/lib/image-compressor');
                                                const rotated = await rotateImageDataUrl(files.pfp, 90);
                                                setFiles(prev => ({ ...prev, pfp: rotated }));
                                                toast.success('Photo rotated 90°.');
                                            } catch (_err) {
                                                toast.error('Could not rotate photo.');
                                            }
                                        }}
                                        className="mt-2 cursor-pointer text-[11px] font-semibold text-slate-600 hover:text-indigo-700 bg-slate-50 hover:bg-indigo-50 border border-slate-200 rounded-md px-2.5 py-1 transition"
                                        aria-label="Rotate student photo 90 degrees"
                                    >
                                        ↻ Rotate 90°
                                    </button>
                                )}
                                <input
                                    ref={pfpInputRef}
                                    type="file"
                                    accept="image/jpeg,image/png,image/webp"
                                    onChange={(e) => handleFileChange(e, 'pfp')}
                                    className="hidden"
                                    id="student-photo-file-input"
                                    aria-label="Student photograph upload"
                                />
                            </div>
                        </div>
                        <div className="w-full md:w-auto">
                            <label className={labelClasses + " mb-2"}>Signature Photo <span className="text-red-500">*</span></label>
                            <div className="flex flex-col items-center">
                                <div 
                                    onClick={() => setIsSignatureGuidanceModalOpen(true)}
                                    className="w-56 h-20 border-2 border-dashed border-indigo-200 hover:border-indigo-400 bg-white flex items-center justify-center overflow-hidden mb-3 rounded-lg transition-colors cursor-pointer"
                                    role="button"
                                    tabIndex={0}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter' || e.key === ' ') {
                                            e.preventDefault();
                                            setIsSignatureGuidanceModalOpen(true);
                                        }
                                    }}
                                    aria-label={files.signature ? 'Change Signature' : 'Upload Signature'}
                                >
                                    {files.signature ? (
                                        <TransparentSignaturePreview
                                            src={files.signature}
                                            alt="Signature Preview"
                                            className="w-full h-full object-contain"
                                            width={224}
                                            height={80}
                                            disableAutoRotate={sigManuallyRotated}
                                        />
                                    ) : (
                                        <span className="text-[10px] text-gray-400 uppercase font-bold">Signature Preview</span>
                                    )}
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setIsSignatureGuidanceModalOpen(true)}
                                    className="cursor-pointer bg-white border border-indigo-200 hover:border-indigo-400 hover:bg-indigo-50 text-indigo-700 text-xs font-bold py-2 px-4 rounded-lg shadow-sm transition-all duration-200 ease-in-out flex items-center justify-center gap-2 w-full max-w-[180px]"
                                    aria-label={files.signature ? 'Change Signature' : 'Upload Signature'}
                                >
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12"></path></svg>
                                    {files.signature ? 'Change Signature' : 'Upload Signature'}
                                </button>
                                {files.signature && (
                                    <button
                                        type="button"
                                        onClick={async () => {
                                            try {
                                                const { rotateImageDataUrl } = await import('@/lib/image-compressor');
                                                const rotated = await rotateImageDataUrl(files.signature, 90);
                                                setSigManuallyRotated(true);
                                                setFiles(prev => ({ ...prev, signature: rotated }));
                                                toast.success('Signature rotated 90°.');
                                            } catch (_err) {
                                                toast.error('Could not rotate signature.');
                                            }
                                        }}
                                        className="mt-2 cursor-pointer text-[11px] font-semibold text-slate-600 hover:text-indigo-700 bg-slate-50 hover:bg-indigo-50 border border-slate-200 rounded-md px-2.5 py-1 transition"
                                        aria-label="Rotate student signature 90 degrees"
                                    >
                                        ↻ Rotate 90°
                                    </button>
                                )}
                                <input
                                    ref={sigInputRef}
                                    type="file"
                                    accept="image/jpeg,image/png,image/webp"
                                    onChange={(e) => handleFileChange(e, 'signature')}
                                    className="hidden"
                                    id="student-signature-file-input"
                                    aria-label="Student handwritten signature upload"
                                />
                            </div>
                        </div>
                    </div>

                    {/* Numbered Form Fields */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-x-10 gap-y-6">
                        <div className="md:col-span-2 flex items-center gap-3 pb-2 border-b border-gray-200 mb-4 mt-2">
                            <div className="w-8 h-8 rounded-full bg-indigo-100 flex items-center justify-center text-indigo-600 font-bold text-sm">1</div>
                            <h3 className="text-lg font-bold text-gray-900 tracking-tight uppercase">Personal & Academic Details</h3>
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="student-name" className={labelClasses}>1. Name of the Student (as per memo) <span className="text-red-500">*</span></label>
                            <input id="student-name" required maxLength="50" value={form.name} onChange={e => setForm({...form, name: e.target.value.toUpperCase()})} className={inputClasses} placeholder="FULL NAME" />
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="father-name" className={labelClasses}>2. Father&apos;s Name (as per memo) <span className="text-red-500">*</span></label>
                            <input id="father-name" required maxLength="50" value={form.father_name} onChange={e => setForm({...form, father_name: e.target.value.toUpperCase()})} className={inputClasses} placeholder="FATHER&apos;S FULL NAME" />
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="mother-name" className={labelClasses}>3. Mother&apos;s Name (as per memo) <span className="text-red-500">*</span></label>
                            <input id="mother-name" required maxLength="50" value={form.mother_name} onChange={e => setForm({...form, mother_name: e.target.value.toUpperCase()})} className={inputClasses} placeholder="MOTHER&apos;S FULL NAME" />
                        </div>

                        <div className="space-y-1">
                            <label id="exam-branch-label" className={labelClasses}>4. Entrance Exam & Branch <span className="text-red-500">*</span></label>
                            <div className="grid grid-cols-2 gap-2">
                                <select required value={form.entrance_exam} onChange={e => setForm({...form, entrance_exam: e.target.value})} className={inputClasses} aria-labelledby="exam-branch-label">
                                    <option value="TG EAPCET">TG EAPCET</option>
                                    <option value="TG ECET">TG ECET</option>
                                </select>
                                <select required value={form.branch} onChange={e => setForm({...form, branch: e.target.value})} className={inputClasses} aria-label="Branch">
                                    {COLLEGE_CONFIG.branches.map(b => <option key={b.code} value={b.name}>{b.name}</option>)}
                                </select>
                            </div>
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="exam-rank" className={labelClasses}>5. TG ECET / TG EAPCET Rank Details <span className="text-red-500">*</span></label>
                            <input id="exam-rank" required type="number" min="1" max="200000" value={form.exam_rank} onChange={e => setForm({...form, exam_rank: e.target.value})} className={inputClasses} placeholder="ENTRANCE RANK" />
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="area-status" className={labelClasses}>6. Area</label>
                            <select id="area-status" value={form.area_status} onChange={e => setForm({...form, area_status: e.target.value})} className={inputClasses}>
                                <option value="Local">Local</option>
                                <option value="Non-Local">Non-Local</option>
                            </select>
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="category" className={labelClasses}>7. Category <span className="text-red-500">*</span></label>
                            <select id="category" required value={form.category} onChange={e => setForm({...form, category: e.target.value})} className={inputClasses}>
                                {COLLEGE_CONFIG.categories.map(c => <option key={c} value={c}>{c}</option>)}
                            </select>
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="sub-caste" className={labelClasses}>8. Sub Caste <span className="text-red-500">*</span></label>
                            <input id="sub-caste" required maxLength="50" value={form.sub_caste} onChange={e => setForm({...form, sub_caste: e.target.value.toUpperCase()})} className={inputClasses} placeholder="SUB CASTE" />
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="seat-allotted" className={labelClasses}>9. Seat Allotted Category</label>
                            <input id="seat-allotted" maxLength="20" value={form.seat_allotted_category} onChange={e => setForm({...form, seat_allotted_category: e.target.value.toUpperCase()})} className={inputClasses} placeholder="e.g. OC_GEN_UR" />
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="dob" className={labelClasses}>10. Date of Birth <span className="text-red-500">*</span></label>
                            <DatePicker
                                id="dob"
                                selected={form.dob ? parseDate(form.dob) : null}
                                onChange={(date) => setForm({ ...form, dob: date ? toMySQLDate(date) : '' })}
                                dateFormat="dd-MM-yyyy"
                                placeholderText="DD-MM-YYYY"
                                showYearDropdown
                                dropdownMode="select"
                                maxDate={new Date()}
                                customInput={<DatePickerInput className={inputClasses} placeholder="DD-MM-YYYY" />}
                            />
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="gender" className={labelClasses}>11. Gender <span className="text-red-500">*</span></label>
                            <select id="gender" required value={form.gender} onChange={e => setForm({...form, gender: e.target.value})} className={inputClasses}>
                                <option value="MALE">Male</option>
                                <option value="FEMALE">Female</option>
                            </select>
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="nationality" className={labelClasses}>12. Nationality <span className="text-red-500">*</span></label>
                            <input id="nationality" required maxLength="30" value={form.nationality} onChange={e => setForm({...form, nationality: e.target.value.toUpperCase()})} className={inputClasses} />
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="religion" className={labelClasses}>13. Religion <span className="text-red-500">*</span></label>
                            <select 
                                id="religion" 
                                required 
                                value={form.religion} 
                                onChange={e => setForm({...form, religion: e.target.value.toUpperCase()})} 
                                className={inputClasses}
                            >
                                <option value="">SELECT RELIGION</option>
                                {COLLEGE_CONFIG.religions.map(r => (
                                    <option key={r} value={r.toUpperCase()}>{r.toUpperCase()}</option>
                                ))}
                            </select>
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="mother-tongue" className={labelClasses}>14. Mother Tongue <span className="text-red-500">*</span></label>
                            <input id="mother-tongue" required maxLength="30" value={form.mother_tongue} onChange={e => setForm({...form, mother_tongue: e.target.value.toUpperCase()})} className={inputClasses} placeholder="MOTHER TONGUE" />
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="blood-group" className={labelClasses}>15. Blood Group</label>
                            <select id="blood-group" value={form.blood_group} onChange={e => setForm({...form, blood_group: e.target.value})} className={inputClasses}>
                                <option value="">Select Blood Group</option>
                                {COLLEGE_CONFIG.bloodGroups.map(bg => <option key={bg} value={bg}>{bg}</option>)}
                            </select>
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="ssc-marks" className={labelClasses}>16. SSC / 10th Marks <span className="text-red-500">*</span></label>
                            <input id="ssc-marks" required type="number" step="any" min="0" value={form.ssc_marks} onChange={e => setForm({...form, ssc_marks: e.target.value})} className={inputClasses} placeholder="TOTAL MARKS / CGPA (e.g. 9.5 or 580)" />
                        </div>

                        <div className="space-y-1 md:col-span-2">
                            <label htmlFor="inter-marks" className={labelClasses}>17. Intermediate (for TG EAPCET) / Diploma (for TG ECET) Marks <span className="text-red-500">*</span></label>
                            <input 
                                id="inter-marks" 
                                required 
                                type="number" 
                                min="0" 
                                max="1000" 
                                step="any" 
                                value={form.inter_diploma_marks} 
                                onChange={e => {
                                    let val = e.target.value;
                                    if (val !== '' && val !== '.') {
                                        const num = parseFloat(val);
                                        if (!isNaN(num)) {
                                            if (num > 1000) {
                                                val = '1000';
                                            } else if (num < 0) {
                                                val = '0';
                                            }
                                        }
                                    }
                                    setForm(prev => ({ ...prev, inter_diploma_marks: val }));
                                }} 
                                className={inputClasses} 
                                placeholder="MARKS OBTAINED" 
                            />
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="place-of-birth" className={labelClasses}>18. Place of Birth</label>
                            <input id="place-of-birth" maxLength="50" value={form.place_of_birth} onChange={e => setForm({...form, place_of_birth: e.target.value.toUpperCase()})} className={inputClasses} />
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="father-occupation" className={labelClasses}>19. Father&apos;s Occupation</label>
                            <input id="father-occupation" maxLength="50" value={form.father_occupation} onChange={e => setForm({...form, father_occupation: e.target.value.toUpperCase()})} className={inputClasses} />
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="annual-income" className={labelClasses}>20. Annual Income <span className="text-red-500">*</span></label>
                            <select 
                                id="annual-income"
                                required 
                                value={form.annual_income} 
                                onChange={e => setForm({...form, annual_income: e.target.value})}
                                className={inputClasses}
                            >
                                <option value="">Select Annual Income</option>
                                {COLLEGE_CONFIG.annualIncomes.map(income => (
                                    <option key={income} value={income}>{income}</option>
                                ))}
                            </select>
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="aadhaar" className={labelClasses}>21. Student Aadhaar Number <span className="text-red-500">*</span></label>
                            <input 
                                id="aadhaar"
                                required 
                                pattern="[0-9]{4}\s[0-9]{4}\s[0-9]{4}" 
                                title="Enter a valid 12-digit Aadhaar number" 
                                value={form.aadhaar_no} 
                                onChange={e => setForm({...form, aadhaar_no: formatAadhaar(e.target.value)})} 
                                maxLength={14} 
                                className={inputClasses} 
                                placeholder="XXXX XXXX XXXX" 
                            />
                        </div>

                        <div className="space-y-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                    <label htmlFor="apaar_id" className={`${labelClasses} mb-0`}>
                                        Student APAAR ID (Academic Bank of Credits)
                                    </label>
                                    <span className="text-xs text-slate-500 font-normal">(Optional - 12 Digits)</span>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setIsApaarGuidanceModalOpen(true)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-[#0b3578] hover:text-blue-700 bg-blue-50/80 hover:bg-blue-100 border border-blue-200 rounded-md font-semibold focus:outline-none focus:ring-2 focus:ring-[#0b3578]/20 transition-colors cursor-pointer"
                                    title="How to get your APAAR ID"
                                    aria-label="How to get your APAAR ID"
                                >
                                    <HelpCircle className="w-3.5 h-3.5 text-[#0b3578] shrink-0" aria-hidden="true" />
                                    <span>Guidance</span>
                                </button>
                            </div>
                            <input 
                                id="apaar_id"
                                pattern="[0-9]{4}\s[0-9]{4}\s[0-9]{4}" 
                                title="Enter a valid 12-digit APAAR ID" 
                                value={form.apaar_id || ''} 
                                onChange={e => setForm({...form, apaar_id: formatApaar(e.target.value)})} 
                                maxLength={14} 
                                className={inputClasses} 
                                placeholder="XXXX XXXX XXXX" 
                            />
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="student-mobile" className={labelClasses}>22. Student Mobile Number <span className="text-red-500">*</span></label>
                            <input id="student-mobile" required pattern="[0-9]{10}" title="Enter a valid 10-digit mobile number" value={form.student_mobile} onChange={e => setForm({...form, student_mobile: e.target.value})} maxLength={10} className={inputClasses} />
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="guardian-mobile" className={labelClasses}>23. Father / Guardian Mobile Number <span className="text-red-500">*</span></label>
                            <input id="guardian-mobile" required pattern="[0-9]{10}" title="Enter a valid 10-digit mobile number" value={form.guardian_mobile} onChange={e => setForm({...form, guardian_mobile: e.target.value})} maxLength={10} className={inputClasses} />
                        </div>

                        <div className="space-y-2 md:col-span-2 bg-gradient-to-br from-blue-50/50 to-indigo-50/30 p-4 rounded-xl border border-blue-100 shadow-sm">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                <label htmlFor="email" className={labelClasses + " mb-0"}>
                                    24. Mail ID of the Student <span className="text-red-500">*</span>
                                </label>
                                {emailState.status === 'VERIFIED' && (
                                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                        Verified
                                    </span>
                                )}
                            </div>

                            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                                <div className="relative flex-1">
                                    <input
                                        id="email"
                                        type="email"
                                        required
                                        maxLength="255"
                                        disabled={emailState.status === 'VERIFIED' || emailState.status === 'SENDING' || emailState.status === 'VERIFYING'}
                                        value={form.email}
                                        onChange={e => handleEmailChange(e.target.value)}
                                        className={inputClasses + " mt-0 disabled:bg-gray-100/80 disabled:text-gray-600 disabled:cursor-not-allowed"}
                                        placeholder="student@example.com"
                                    />
                                </div>

                                {emailState.status === 'VERIFIED' ? (
                                    <button
                                        type="button"
                                        onClick={() => handleEmailChange(form.email)}
                                        className="px-4 py-3 bg-white hover:bg-gray-50 text-gray-700 text-xs font-bold uppercase tracking-wider rounded-lg border border-gray-300 shadow-sm transition-colors whitespace-nowrap"
                                        title="Change email and re-verify"
                                    >
                                        Change Email
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={handleSendOtp}
                                        disabled={!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email?.trim() || '') || emailState.status === 'SENDING' || emailState.cooldown > 0}
                                        className="px-5 py-3 bg-[#0b3578] hover:bg-[#082452] disabled:bg-gray-300 disabled:text-gray-500 disabled:cursor-not-allowed text-white text-xs font-bold uppercase tracking-wider rounded-lg shadow-sm transition-all duration-150 flex items-center justify-center gap-2 whitespace-nowrap"
                                    >
                                        {emailState.status === 'SENDING' ? (
                                            <>
                                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                                <span>Sending Code...</span>
                                            </>
                                        ) : emailState.cooldown > 0 ? (
                                            <>
                                                <RefreshCw className="w-3.5 h-3.5" />
                                                <span>Resend in {emailState.cooldown}s</span>
                                            </>
                                        ) : (
                                            <>
                                                <Mail className="w-3.5 h-3.5" />
                                                <span>{emailState.status === 'SENT' ? 'Resend OTP' : 'Verify Email'}</span>
                                            </>
                                        )}
                                    </button>
                                )}
                            </div>

                            {/* OTP Entry Card */}
                            {(emailState.status === 'SENT' || emailState.status === 'VERIFYING') && (
                                <div className="mt-3 p-4 bg-white rounded-lg border border-blue-200 shadow-sm space-y-3">
                                    <div className="flex items-start gap-2 text-xs text-gray-600">
                                        <Mail className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                                        <p>
                                            We sent a 6-digit verification code to <strong className="text-gray-900 font-semibold">{emailState.maskedEmail || form.email}</strong>. It expires in 10 minutes.
                                        </p>
                                    </div>

                                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                                        <input
                                            id="admission-otp"
                                            type="text"
                                            inputMode="numeric"
                                            autoComplete="one-time-code"
                                            maxLength={6}
                                            value={emailState.otp}
                                            onChange={e => setEmailState(prev => ({ ...prev, otp: e.target.value.replace(/\D/g, '').slice(0, 6), error: '' }))}
                                            className="px-4 py-2.5 text-center font-mono text-lg tracking-[0.3em] font-bold border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 outline-none w-full sm:w-48"
                                            placeholder="• • • • • •"
                                            disabled={emailState.status === 'VERIFYING'}
                                        />

                                        <button
                                            type="button"
                                            onClick={handleVerifyOtp}
                                            disabled={emailState.otp.trim().length !== 6 || emailState.status === 'VERIFYING'}
                                            className="px-6 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:bg-gray-300 disabled:text-gray-500 disabled:cursor-not-allowed text-white text-xs font-bold uppercase tracking-wider rounded-lg shadow-sm transition-colors flex items-center justify-center gap-1.5"
                                        >
                                            {emailState.status === 'VERIFYING' ? (
                                                <>
                                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                                    <span>Verifying...</span>
                                                </>
                                            ) : (
                                                <>
                                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                                    <span>Submit Code</span>
                                                </>
                                            )}
                                        </button>
                                    </div>

                                    {emailState.error && (
                                        <div className="flex items-center gap-1.5 text-xs text-red-600 font-medium">
                                            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                                            <span>{emailState.error}</span>
                                        </div>
                                    )}
                                </div>
                            )}

                            {emailState.status === 'IDLE' && emailState.error && (
                                <div className="flex items-center gap-1.5 text-xs text-red-600 font-medium mt-1">
                                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                                    <span>{emailState.error}</span>
                                </div>
                            )}
                        </div>

                        <div className="space-y-1 md:col-span-2">
                            <label htmlFor="fee-reimbursement" className={labelClasses}>25. Whether you come under Fee-Reimbursement Category</label>
                            <select id="fee-reimbursement" value={form.fee_reimbursement} onChange={e => setForm({...form, fee_reimbursement: e.target.value})} className={inputClasses}>
                                <option value="NO">NO</option>
                                <option value="YES">YES</option>
                                <option value="GOV">GOV</option>
                            </select>
                        </div>

                        <div className="md:col-span-2 mt-4">
                            <label className={labelClasses + " mb-2"}>26. Identification Marks (As per SSC memo)</label>
                            <table className="w-full border-collapse border border-gray-300 rounded-lg overflow-hidden">
                                <thead className="bg-gray-100">
                                    <tr>
                                        <th className="border border-gray-300 p-2 text-xs uppercase w-16">Slot</th>
                                        <th className="border border-gray-300 p-2 text-xs uppercase">Description of Mark</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    <tr>
                                        <td className="border border-gray-300 p-2 text-center font-bold">1</td>
                                        <td className="border border-gray-300 p-0">
                                            <input maxLength="100" value={form.identification_mark_1} onChange={e => setForm({...form, identification_mark_1: e.target.value})} className="w-full p-2 border-none focus:ring-0 text-sm" placeholder="Identification Mark 1 (As per SSC memo)" />
                                        </td>
                                    </tr>
                                    <tr>
                                        <td className="border border-gray-300 p-2 text-center font-bold">2</td>
                                        <td className="border border-gray-300 p-0">
                                            <input maxLength="100" value={form.identification_mark_2} onChange={e => setForm({...form, identification_mark_2: e.target.value})} className="w-full p-2 border-none focus:ring-0 text-sm" placeholder="Identification Mark 2 (As per SSC memo)" />
                                        </td>
                                    </tr>
                                </tbody>
                            </table>
                        </div>

                        {/* 27. Contact / Current Address */}
                        <div className="md:col-span-2 flex items-center gap-3 pb-2 border-b border-gray-200 mb-4 mt-6">
                            <div className="w-8 h-8 rounded-full bg-indigo-100 flex items-center justify-center text-indigo-600 font-bold text-sm">2</div>
                            <h3 className="text-lg font-bold text-gray-900 tracking-tight uppercase">Contact / Current Address</h3>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:col-span-2">
                            <div className="space-y-1">
                                <label htmlFor="curr_house_no" className={labelClasses}>House No. <span className="text-red-500">*</span></label>
                                <input id="curr_house_no" required maxLength="50" value={form.curr_house_no} onChange={e => handleAddressChange('curr_house_no', e.target.value.toUpperCase(), true)} className={inputClasses} placeholder="e.g. H.NO 1-2-3" />
                            </div>
                            <div className="space-y-1">
                                <label htmlFor="curr_apartment" className={labelClasses}>Apartment / Suite / Address Line 2</label>
                                <input id="curr_apartment" maxLength="100" value={form.curr_apartment} onChange={e => handleAddressChange('curr_apartment', e.target.value.toUpperCase(), true)} className={inputClasses} placeholder="e.g. APARTMENT / AREA" />
                            </div>
                            <div className="space-y-1">
                                <label htmlFor="curr_street" className={labelClasses}>Street Name <span className="text-red-500">*</span></label>
                                <input id="curr_street" required maxLength="100" value={form.curr_street} onChange={e => handleAddressChange('curr_street', e.target.value.toUpperCase(), true)} className={inputClasses} placeholder="e.g. STREET / ROAD" />
                            </div>
                            <div className="space-y-1">
                                <label htmlFor="curr_city" className={labelClasses}>City / Town / Village <span className="text-red-500">*</span></label>
                                <input id="curr_city" required maxLength="100" value={form.curr_city} onChange={e => handleAddressChange('curr_city', e.target.value.toUpperCase(), true)} className={inputClasses} placeholder="e.g. CITY" />
                            </div>
                            <div className="space-y-1">
                                <label htmlFor="curr_state" className={labelClasses}>State <span className="text-red-500">*</span></label>
                                <input id="curr_state" required maxLength="100" value={form.curr_state} onChange={e => handleAddressChange('curr_state', e.target.value.toUpperCase(), true)} className={inputClasses} placeholder="e.g. TELANGANA" />
                            </div>
                            <div className="space-y-1">
                                <label htmlFor="curr_pincode" className={labelClasses}>PIN Code <span className="text-red-500">*</span></label>
                                <input id="curr_pincode" required pattern="[0-9]{6}" title="Enter a valid 6-digit PIN code" value={form.curr_pincode} onChange={e => handleAddressChange('curr_pincode', e.target.value.replace(/\D/g, ''), true)} maxLength={6} className={inputClasses} placeholder="e.g. 506009" />
                            </div>
                            <div className="space-y-1 md:col-span-2">
                                <label htmlFor="curr_country" className={labelClasses}>Country <span className="text-red-500">*</span></label>
                                <input id="curr_country" required maxLength="50" value={form.curr_country} onChange={e => handleAddressChange('curr_country', e.target.value.toUpperCase(), true)} className={inputClasses} placeholder="INDIA" />
                            </div>
                        </div>

                        {/* 28. Permanent Address */}
                        <div className="md:col-span-2 flex items-center justify-between pb-2 border-b border-gray-200 mb-4 mt-6">
                            <div className="flex items-center gap-3">
                                <div className="w-8 h-8 rounded-full bg-indigo-100 flex items-center justify-center text-indigo-600 font-bold text-sm">3</div>
                                <h3 className="text-lg font-bold text-gray-900 tracking-tight uppercase">Permanent Address</h3>
                            </div>
                            <div className="flex items-center gap-2">
                                <input 
                                    type="checkbox" 
                                    id="is_current_same_as_permanent" 
                                    checked={form.is_current_same_as_permanent} 
                                    onChange={e => handleCheckboxChange(e.target.checked)} 
                                    className="h-4 w-4 text-indigo-600 border-gray-300 rounded focus:ring-indigo-500 cursor-pointer" 
                                />
                                <label htmlFor="is_current_same_as_permanent" className="text-xs font-semibold text-gray-600 uppercase tracking-wide cursor-pointer hover:text-indigo-600 transition-colors">
                                    Mark as permanent address
                                </label>
                            </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:col-span-2">
                            <div className="space-y-1">
                                <label htmlFor="perm_house_no" className={labelClasses}>House No. <span className="text-red-500">*</span></label>
                                <input id="perm_house_no" required maxLength="50" disabled={form.is_current_same_as_permanent} value={form.perm_house_no} onChange={e => handleAddressChange('perm_house_no', e.target.value.toUpperCase(), false)} className={inputClasses + " disabled:bg-gray-100 disabled:cursor-not-allowed"} placeholder="e.g. H.NO 1-2-3" />
                            </div>
                            <div className="space-y-1">
                                <label htmlFor="perm_apartment" className={labelClasses}>Apartment / Suite / Address Line 2</label>
                                <input id="perm_apartment" maxLength="100" disabled={form.is_current_same_as_permanent} value={form.perm_apartment} onChange={e => handleAddressChange('perm_apartment', e.target.value.toUpperCase(), false)} className={inputClasses + " disabled:bg-gray-100 disabled:cursor-not-allowed"} placeholder="e.g. APARTMENT / AREA" />
                            </div>
                            <div className="space-y-1">
                                <label htmlFor="perm_street" className={labelClasses}>Street Name <span className="text-red-500">*</span></label>
                                <input id="perm_street" required maxLength="100" disabled={form.is_current_same_as_permanent} value={form.perm_street} onChange={e => handleAddressChange('perm_street', e.target.value.toUpperCase(), false)} className={inputClasses + " disabled:bg-gray-100 disabled:cursor-not-allowed"} placeholder="e.g. STREET / ROAD" />
                            </div>
                            <div className="space-y-1">
                                <label htmlFor="perm_city" className={labelClasses}>City / Town / Village <span className="text-red-500">*</span></label>
                                <input id="perm_city" required maxLength="100" disabled={form.is_current_same_as_permanent} value={form.perm_city} onChange={e => handleAddressChange('perm_city', e.target.value.toUpperCase(), false)} className={inputClasses + " disabled:bg-gray-100 disabled:cursor-not-allowed"} placeholder="e.g. CITY" />
                            </div>
                            <div className="space-y-1">
                                <label htmlFor="perm_state" className={labelClasses}>State <span className="text-red-500">*</span></label>
                                <input id="perm_state" required maxLength="100" disabled={form.is_current_same_as_permanent} value={form.perm_state} onChange={e => handleAddressChange('perm_state', e.target.value.toUpperCase(), false)} className={inputClasses + " disabled:bg-gray-100 disabled:cursor-not-allowed"} placeholder="e.g. TELANGANA" />
                            </div>
                            <div className="space-y-1">
                                <label htmlFor="perm_pincode" className={labelClasses}>PIN Code <span className="text-red-500">*</span></label>
                                <input id="perm_pincode" required pattern="[0-9]{6}" title="Enter a valid 6-digit PIN code" disabled={form.is_current_same_as_permanent} value={form.perm_pincode} onChange={e => handleAddressChange('perm_pincode', e.target.value.replace(/\D/g, ''), false)} maxLength={6} className={inputClasses + " disabled:bg-gray-100 disabled:cursor-not-allowed"} placeholder="e.g. 506009" />
                            </div>
                            <div className="space-y-1 md:col-span-2">
                                <label htmlFor="perm_country" className={labelClasses}>Country <span className="text-red-500">*</span></label>
                                <input id="perm_country" required maxLength="50" disabled={form.is_current_same_as_permanent} value={form.perm_country} onChange={e => handleAddressChange('perm_country', e.target.value.toUpperCase(), false)} className={inputClasses + " disabled:bg-gray-100 disabled:cursor-not-allowed"} placeholder="INDIA" />
                            </div>
                        </div>

                        {/* Legal Consent Checkbox */}
                        <div className="md:col-span-2 mt-8 p-4 sm:p-6 bg-gradient-to-br from-indigo-50 to-blue-50/50 border border-indigo-100 rounded-xl shadow-sm">
                            <div className="flex items-start gap-3 sm:gap-4">
                                <div className="flex items-center h-5 mt-1 shrink-0">
                                    <input 
                                        type="checkbox" 
                                        id="legal_consent" 
                                        required
                                        checked={form.legal_consent} 
                                        onChange={e => setForm({...form, legal_consent: e.target.checked})} 
                                        className="w-5 h-5 text-indigo-600 border-gray-300 rounded focus:ring-indigo-500 cursor-pointer" 
                                    />
                                </div>
                                <label htmlFor="legal_consent" className="text-sm text-gray-700 select-none cursor-pointer leading-relaxed">
                                    <span className="font-bold text-gray-900 block mb-1">Declaration & Consent <span className="text-red-500">*</span></span>
                                    I hereby declare that the information provided is accurate. I consent to the collection, secure storage, and processing of my Personal Identifiable Information (PII), including my Aadhaar number, for institutional, academic, and governmental verification purposes. I agree to the <a href="/terms" target="_blank" className="text-indigo-600 underline font-medium hover:text-indigo-800">Terms & Conditions</a> and <a href="/privacy-policy" target="_blank" className="text-indigo-600 underline font-medium hover:text-indigo-800">Privacy Policy</a>.
                                </label>
                            </div>
                        </div>
                    </div>

                    {/* Proceed to Review Action */}
                    <div className="pt-8 flex justify-end">
                        <button 
                            type="submit" 
                            disabled={loading || !form.legal_consent} 
                            className="relative overflow-hidden group bg-indigo-600 text-white font-bold py-3.5 px-8 rounded-xl hover:bg-indigo-700 disabled:bg-gray-300 disabled:text-gray-500 disabled:cursor-not-allowed transition-all duration-300 shadow-md hover:shadow-xl hover:-translate-y-0.5 cursor-pointer"
                        >
                            <span className="relative z-10 flex items-center gap-2">
                                Proceed to Review
                                <ArrowRight className="w-5 h-5 group-hover:translate-x-1 transition-transform" />
                            </span>
                        </button>
                    </div>
                </form>

                {/* On-Demand Photo Guidance Modal */}
                <PhotoGuidanceModal 
                    open={isPhotoGuidanceModalOpen} 
                    onClose={() => setIsPhotoGuidanceModalOpen(false)} 
                    onSelectPhoto={() => pfpInputRef.current?.click()} 
                />

                {/* On-Demand Signature Guidance Modal */}
                <SignatureGuidanceModal 
                    open={isSignatureGuidanceModalOpen} 
                    onClose={() => setIsSignatureGuidanceModalOpen(false)} 
                    onSelectSignature={() => sigInputRef.current?.click()} 
                />

                {/* On-Demand APAAR ID Guidance Modal */}
                <ApaarGuidanceModal 
                    open={isApaarGuidanceModalOpen} 
                    onClose={() => setIsApaarGuidanceModalOpen(false)} 
                />
            </main>
            </div>
        </div>
        </>
    );
};

export default AdmissionPage;


