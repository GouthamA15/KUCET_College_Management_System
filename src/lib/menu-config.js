// Single source-of-truth menu configuration per role
export const NAV_MENU_CONFIG = {
  guest: [
    { label: 'STUDENT LOGIN', action: 'open-panel-student' },
    { label: 'STAFF LOGIN', action: 'open-panel-staff' }
  ],
  student: [
    { label: 'HOME', route: '/student' },
    { label: 'PROFILE', route: '/student/profile' },
    { label: 'ACADEMICS', route: '/student/academics' },
    { label: 'EXAMINATIONS', route: '/student/examinations', disabled: true, badge: 'COMING SOON' },
    { label: 'FEES', route: '/student/finances' },
    { label: 'TIME TABLE', route: '/student/timetable' },
    { label: 'MY EVENT', route: '/events' },
    { label: 'REQUESTS', children: [
        { label: 'Certificates', route: '/student/requests/certificates' }
      ]
      
    },

    { label: 'SETTINGS', children: [
        { label: 'Edit Profile', route: '/student/settings/edit-profile' },
        { label: 'Security & Privacy', route: '/student/settings/security' },
        { label: 'APAAR ID Guidance', route: '/student/apaar' }
      ]
    }
  ],
  staff: [
    { label: 'DASHBOARD', route: '/staff/admission/dashboard' },
    { label: 'PROFILE', route: '/staff/admission/profile' },
    { label: 'SETTINGS', children: [
        { label: 'Edit Profile', route: '/staff/settings/edit-profile' },
        { label: 'Security & Privacy', route: '/staff/settings/security' }
      ]
    },
  ],
  admission: [
    { label: 'DASHBOARD', route: '/staff/admission/dashboard' },
    { label: 'PROFILE', route: '/staff/admission/profile' },
    { label: 'STUDENT RECORDS', children: [
        { label: 'Student Registry', route: '/staff/admission/student-management' },
        { label: 'Student Requests', route: '/staff/admission/requests' },
        { label: 'Finalize', route: '/staff/admission/finalize' },
        { label: 'ID Cards (Standard QR)', route: '/staff/admission/id-cards' },
        { label: 'Roll Number QR ID Cards', route: '/staff/admission/id-cards/roll-number' },
        { label: 'Public ID QR ID Cards', route: '/staff/admission/id-cards/public-id' },
        { label: 'Bulk ID Card Download', route: '/staff/admission/id-cards/bulk' }
      ]
    },
    { label: 'SETTINGS', children: [
        { label: 'Edit Profile', route: '/staff/settings/edit-profile' },
        { label: 'Security & Privacy', route: '/staff/settings/security' }
      ]
    },
  ],
  scholarship: [
    { label: 'DASHBOARD', route: '/staff/scholarship/dashboard' },
    { label: 'PROFILE', route: '/staff/scholarship/profile' },
    { label: 'STUDENT RECORDS', route: '/staff/scholarship/student-records' },
    { label: 'REQUESTS', route: '/staff/scholarship/dashboard?view=requests&scroll=1' },
    // { label: 'VERIFICATION', route: '/staff/scholarship/dashboard?view=certificates&scroll=1' },
    { label: 'SETTINGS', children: [
        { label: 'Edit Profile', route: '/staff/settings/edit-profile' },
        { label: 'Security & Privacy', route: '/staff/settings/security' }
      ]
    },
  ],
  staffAdmission: [
    { label: 'DASHBOARD', route: '/staff/admission/dashboard' },
    { label: 'PROFILE', route: '/staff/admission/profile' },
    { label: 'STUDENT RECORDS', children: [
        { label: 'Student Registry', route: '/staff/admission/student-management' },
        { label: 'Student Requests', route: '/staff/admission/requests' },
        { label: 'Finalize', route: '/staff/admission/finalize' },
        { label: 'ID Cards (Standard QR)', route: '/staff/admission/id-cards' },
        { label: 'Roll Number QR ID Cards', route: '/staff/admission/id-cards/roll-number' },
        { label: 'Public ID QR ID Cards', route: '/staff/admission/id-cards/public-id' },
        { label: 'Bulk ID Card Download', route: '/staff/admission/id-cards/bulk' }
      ]
    },
    { label: 'SETTINGS', children: [
        { label: 'Edit Profile', route: '/staff/settings/edit-profile' },
        { label: 'Security & Privacy', route: '/staff/settings/security' }
      ]
    },
  ],
  staffScholarship: [
    { label: 'DASHBOARD', route: '/staff/scholarship/dashboard' },
    { label: 'PROFILE', route: '/staff/scholarship/profile' },
    { label: 'STUDENT RECORDS', route: '/staff/scholarship/student-records' },
    { label: 'REQUESTS', route: '/staff/scholarship/dashboard?view=requests&scroll=1' },
    // { label: 'VERIFICATION', route: '/staff/scholarship/dashboard?view=certificates&scroll=1' },
    { label: 'SETTINGS', children: [
        { label: 'Edit Profile', route: '/staff/settings/edit-profile' },
        { label: 'Security & Privacy', route: '/staff/settings/security' }
      ]
    },
  ],
  faculty: [
    { label: 'DASHBOARD', route: '/staff/faculty/dashboard' },
    { label: 'PROFILE', route: '/staff/faculty/profile' },
    { label: 'ACADEMICS', route: '/staff/faculty/academics' },
    { label: 'TIME TABLE', route: '/staff/faculty/time-table' },
    { label: 'SETTINGS', children: [
        { label: 'Edit Profile', route: '/staff/settings/edit-profile' },
        { label: 'Security & Privacy', route: '/staff/settings/security' }
      ]
    }
  ],
  superAdmin: [
    { label: 'DASHBOARD', route: '/admin/dashboard' },
    { label: 'ACADEMIC CALENDAR', route: '/admin/academic-calendar' },
    { label: 'EXAMINATIONS', route: '/admin/examinations' },
    { label: 'PAYMENTS', route: '/admin/payments' },
    { label: 'MANAGE STAFF', route: '/admin/manage-staff' },
    { label: 'STAFF REQUESTS', route: '/admin/staff-requests' },
    { label: 'INFRASTRUCTURE', children: [
        { label: 'System Configuration', route: '/admin/infrastructure?tab=config' },
        { label: 'Database Sovereignty', route: '/admin/infrastructure?tab=backups' },
        { label: 'Storage Explorer', route: '/admin/infrastructure?tab=storage' }
      ]
    },
    { label: 'AUDIT TRAILS', route: '/admin/audit-logs' },
    { label: 'ARCHIVE CENTER', route: '/admin/archive' },
    { label: 'VERIFICATIONS', route: '/admin/verifications' },
    { label: 'CAMPUS EVENTS', route: '/admin/events' }
  ]
};

/**
 * Filters dynamic menu items based on runtime availability (e.g., active campus tournaments).
 * When all events are disabled by administration, 'MY EVENT' is removed from the navigation.
 */
export function filterDynamicMenuItems(menuItems = [], { hasActiveEvents = false } = {}) {
  if (!menuItems || !Array.isArray(menuItems)) return [];

  return menuItems.filter((item) => {
    if ((item.route === '/events' || item.label === 'MY EVENT') && !hasActiveEvents) {
      return false;
    }
    return true;
  });
}

