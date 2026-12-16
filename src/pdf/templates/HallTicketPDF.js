import React from 'react';
import { Document, Page, Text, View, StyleSheet } from '@react-pdf/renderer';

const styles = StyleSheet.create({
  page: { padding: 28, fontSize: 10, fontFamily: 'Helvetica', color: '#111827' },
  header: { borderBottom: '2px solid #0b3578', paddingBottom: 10, marginBottom: 14 },
  college: { fontSize: 13, fontWeight: 'bold', color: '#0b3578', textAlign: 'center' },
  subtitle: { fontSize: 9, color: '#4b5563', textAlign: 'center', marginTop: 3 },
  title: { fontSize: 12, fontWeight: 'bold', textAlign: 'center', marginTop: 8, textTransform: 'uppercase' },
  metaGrid: { border: '1px solid #d1d5db', padding: 10, marginBottom: 14, borderRadius: 4 },
  metaRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 5 },
  label: { fontWeight: 'bold', color: '#374151' },
  tableHeader: { flexDirection: 'row', backgroundColor: '#0b3578', color: '#ffffff', padding: 6, fontWeight: 'bold' },
  tableRow: { flexDirection: 'row', borderBottom: '1px solid #e5e7eb', padding: 6 },
  colCode: { width: '25%' },
  colSem: { width: '15%' },
  colType: { width: '25%' },
  colStatus: { width: '35%' },
  footer: { marginTop: 22, borderTop: '1px solid #d1d5db', paddingTop: 10, fontSize: 8, color: '#6b7280' },
});

export default function HallTicketPDF({ hallTicket, sessionTitle, studentName }) {
  const subjects = Array.isArray(hallTicket?.metadata?.subjects) ? hallTicket.metadata.subjects : [];
  const issuedDate = hallTicket?.issued_at ? new Date(hallTicket.issued_at).toISOString().slice(0, 10) : '';

  return (
    <Document>
      <Page size="A4" style={styles.page}>
        <View style={styles.header}>
          <Text style={styles.college}>KAKATIYA UNIVERSITY COLLEGE OF ENGINEERING &amp; TECHNOLOGY (KUCET)</Text>
          <Text style={styles.subtitle}>Kakatiya University Campus, Warangal - 506009, Telangana</Text>
          <Text style={styles.title}>Examination Hall Ticket — {sessionTitle || 'University Examination'}</Text>
        </View>

        <View style={styles.metaGrid}>
          <View style={styles.metaRow}>
            <Text><Text style={styles.label}>Hall Ticket No: </Text>{hallTicket.hall_ticket_number}</Text>
            <Text><Text style={styles.label}>Roll Number: </Text>{hallTicket.roll_no}</Text>
          </View>
          <View style={styles.metaRow}>
            <Text><Text style={styles.label}>Student Name: </Text>{studentName || hallTicket.metadata?.student_name || 'Student'}</Text>
            <Text><Text style={styles.label}>Branch: </Text>{hallTicket.branch}</Text>
          </View>
          <View style={styles.metaRow}>
            <Text><Text style={styles.label}>Academic Year: </Text>{hallTicket.academic_year}</Text>
            <Text><Text style={styles.label}>Semester: </Text>Semester {hallTicket.semester}</Text>
          </View>
          <View style={styles.metaRow}>
            <Text><Text style={styles.label}>Exam Centre: </Text>{hallTicket.exam_centre}</Text>
            <Text><Text style={styles.label}>Issued Date: </Text>{issuedDate}</Text>
          </View>
        </View>

        <View>
          <View style={styles.tableHeader}>
            <Text style={styles.colCode}>Subject Code</Text>
            <Text style={styles.colSem}>Sem</Text>
            <Text style={styles.colType}>Attempt Type</Text>
            <Text style={styles.colStatus}>Verification</Text>
          </View>
          {subjects.map((sub, idx) => (
            <View key={`${sub.subject_code}-${idx}`} style={styles.tableRow}>
              <Text style={styles.colCode}>{sub.subject_code}</Text>
              <Text style={styles.colSem}>{sub.subject_semester}</Text>
              <Text style={styles.colType}>{sub.attempt_type}</Text>
              <Text style={styles.colStatus}>Permitted</Text>
            </View>
          ))}
        </View>

        <View style={styles.footer}>
          <Text>Verification Hash: {hallTicket.verification_hash}</Text>
          <Text>Status: {hallTicket.status} — This is a digitally generated KUCET examination hall ticket.</Text>
        </View>
      </Page>
    </Document>
  );
}
