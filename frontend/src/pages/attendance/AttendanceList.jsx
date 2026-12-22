import React, { useState, useEffect, useCallback } from "react";
import { useAuth } from "../../context/AuthContext";
import { useParentPortal } from "../../context/ParentPortalContext";
import { request } from "../../utils/request";
import { API_ENDPOINTS } from "../../utils/endpoints";
import { formatDate, formatTime, PERIOD_MONTHS } from "../../utils/helpers";
import ParentFilterBar from "../../components/common/ParentFilterBar";
import DebouncedSearch from "../../components/common/DebouncedSearch";
import Pagination from "../../components/common/Pagination";
import Modal from "../../components/common/Modal";
import ConfirmDialog from "../../components/common/ConfirmDialog";
import { TableSkeleton } from "../../components/common/Skeleton";
import EmptyState from "../../components/common/EmptyState";
import {
  CheckSquare,
  Plus,
  Edit2,
  Trash2,
  CheckCircle,
  Clock,
  XCircle,
  AlertCircle,
  BookOpen,
  Calendar,
  MapPin,
  Sparkles,
  User,
  Building2,
  Car,
  Home
} from "lucide-react";
import toast from "react-hot-toast";

export default function AttendanceList() {
  const { role, user } = useAuth();
  const { selectedChildId, selectedProgram } = useParentPortal();
  const [attendances, setAttendances] = useState([]);
  const [students, setStudents] = useState([]);
  const [tutors, setTutors] = useState([]);
  const [currentTutor, setCurrentTutor] = useState(null);
  const [units, setUnits] = useState([]);
  const [programs, setPrograms] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedDetail, setSelectedDetail] = useState(null);

  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [search, setSearch] = useState("");
  const [dateFilter, setDateFilter] = useState("");
  const [periodFilter, setPeriodFilter] = useState("Semua Periode");
  const [statusFilter, setStatusFilter] = useState("");
  const [unitFilter, setUnitFilter] = useState("");

  // Modal Student Filter & Search
  const [modalUnitFilter, setModalUnitFilter] = useState("");
  const [modalStudentSearch, setModalStudentSearch] = useState("");

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingAttendance, setEditingAttendance] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [formData, setFormData] = useState({
    student_id: "",
    tutor_id: "",
    program_name: "Pracalis",
    unit_name: "Unit Riscon Rancaekek",
    class_type: "Semi Privat",
    is_home_visit: 0,
    date: new Date().toISOString().split("T")[0],
    start_time: "15:30",
    end_time: "17:00",
    duration_minutes: 90,
    status: "hadir",
    notes: "",
    session_number: 1,
    package_total: 8,
    // Integrated Brief Teaching Journal
    topic: "",
    targets_achieved: "",
    score: 85,
    progress_notes: "",
    homework: "",
    next_target: ""
  });
  const [isSaving, setIsSaving] = useState(false);

  const filteredStudentsForModal = students.filter((s) => {
    const matchUnit = !modalUnitFilter || s.unit_name === modalUnitFilter || s.programs?.some((p) => p.unit_name === modalUnitFilter);
    const matchSearch = !modalStudentSearch || s.name?.toLowerCase().includes(modalStudentSearch.toLowerCase()) || s.nickname?.toLowerCase().includes(modalStudentSearch.toLowerCase());
    return matchUnit && matchSearch;
  });

  const fetchOptions = async () => {
    try {
      if (role === "tutor") {
        const sRes = await request.get(API_ENDPOINTS.TUTOR_STUDENTS.LIST);
        if (sRes.success && sRes.data && sRes.data.length > 0) {
          setStudents(sRes.data);
        } else {
          const allRes = await request.get(API_ENDPOINTS.STUDENTS.LIST, { limit: 100 });
          if (allRes.success) setStudents(allRes.data || []);
        }
      } else {
        const sRes = await request.get(API_ENDPOINTS.STUDENTS.LIST, { limit: 100 });
        if (sRes.success) setStudents(sRes.data || []);
      }

      const [tRes, uRes, pRes] = await Promise.all([
        request.get(API_ENDPOINTS.TUTORS.LIST, { limit: 100 }),
        request.get(API_ENDPOINTS.UNITS.LIST),
        request.get(API_ENDPOINTS.PROGRAMS.LIST),
      ]);
      const tutorList = tRes.data || [];
      if (tRes.success) setTutors(tutorList);
      if (uRes.success) setUnits(uRes.data || []);
      if (pRes.success) setPrograms(pRes.data || []);

      if (role === "tutor") {
        const foundTutor = tutorList.find(
          (t) => t.id === user?.tutor_id || t.user_id === user?.id || (t.email && t.email === user?.email) || t.name === user?.name
        );
        if (foundTutor) setCurrentTutor(foundTutor);
      }
    } catch (err) {
      console.error(err);
    }
  };

  const fetchAttendances = useCallback(async () => {
    try {
      setLoading(true);
      const params = {
        page,
        limit,
        search,
        date: dateFilter,
        period: periodFilter,
        status: statusFilter
      };

      if (unitFilter && unitFilter !== "Semua Unit") {
        params.unit_name = unitFilter;
      }

      if (role === "parent") {
        if (selectedChildId) params.student_id = selectedChildId;
        if (selectedProgram && selectedProgram !== "Semua Program") params.program_name = selectedProgram;
      }

      const res = await request.get(API_ENDPOINTS.ATTENDANCES.LIST, params);
      if (res.success) {
        setAttendances(res.data || []);
        setTotal(res.pagination?.total || res.data?.length || 0);
        setTotalPages(res.pagination?.totalPages || 1);
      }
    } catch (err) {
      toast.error("Gagal memuat data absensi");
    } finally {
      setLoading(false);
    }
  }, [page, limit, search, dateFilter, periodFilter, statusFilter, unitFilter, role, selectedChildId, selectedProgram]);

  useEffect(() => {
    fetchOptions();
  }, []);

  useEffect(() => {
    fetchAttendances();
  }, [fetchAttendances]);

  const handleOpenCreate = () => {
    setEditingAttendance(null);
    setModalUnitFilter("");
    setModalStudentSearch("");
    const firstStudent = students[0];
    const initialProg = firstStudent?.programs?.[0] || firstStudent;
    const cType = initialProg?.class_type || firstStudent?.class_type || (initialProg?.is_home_visit ? "Privat Home Visit" : "Semi Privat");

    let initialTutorId = "";
    if (role === "tutor") {
      const myT = currentTutor || tutors.find((t) => t.id === user?.tutor_id || t.user_id === user?.id || (t.email && t.email === user?.email) || t.name === user?.name);
      initialTutorId = myT?.id || user?.tutor_id || tutors[0]?.id || "";
    } else {
      initialTutorId = initialProg?.tutor_id || firstStudent?.tutor_id || tutors[0]?.id || "";
    }

    setFormData({
      student_id: firstStudent?.id || "",
      tutor_id: initialTutorId,
      program_name: initialProg?.program_name || programs[0]?.name || "Pracalis",
      unit_name: initialProg?.unit_name || units[0]?.name || "Unit Riscon Rancaekek",
      class_type: cType,
      is_home_visit: cType === "Privat Home Visit" ? 1 : 0,
      date: new Date().toISOString().split("T")[0],
      start_time: "15:30",
      end_time: "17:00",
      duration_minutes: 90,
      status: "hadir",
      notes: "",
      session_number: (initialProg?.completed_sessions_month || 0) + 1,
      package_total: initialProg?.package_sessions || 8,
      topic: "",
      targets_achieved: "",
      score: 85,
      progress_notes: "",
      homework: "",
      next_target: ""
    });
    setIsModalOpen(true);
  };

  const handleOpenEdit = (att) => {
    setEditingAttendance(att);
    setModalUnitFilter("");
    setModalStudentSearch("");
    const formattedDate = att.date ? new Date(att.date).toISOString().split("T")[0] : new Date().toISOString().split("T")[0];
    setFormData({
      student_id: att.student_id || "",
      tutor_id: att.tutor_id || "",
      program_name: att.program_name || "Pracalis",
      unit_name: att.unit_name || "Unit Riscon Rancaekek",
      class_type: att.class_type || (att.is_home_visit ? "Privat Home Visit" : "Semi Privat"),
      is_home_visit: att.is_home_visit ? 1 : 0,
      date: formattedDate,
      start_time: formatTime(att.start_time) !== "-" ? formatTime(att.start_time) : "15:30",
      end_time: formatTime(att.end_time) !== "-" ? formatTime(att.end_time) : "17:00",
      duration_minutes: att.duration_minutes || 90,
      status: att.status || "hadir",
      notes: att.notes || "",
      session_number: att.session_number || 1,
      package_total: att.package_total || 8,
      topic: att.topic || "",
      targets_achieved: att.targets_achieved || "",
      score: att.score || 85,
      progress_notes: att.progress_notes || "",
      homework: att.homework || "",
      next_target: att.next_target || ""
    });
    setSelectedDetail(null);
    setIsModalOpen(true);
  };

  const handleDeleteAttendance = async () => {
    if (!deleteTarget) return;
    try {
      setIsDeleting(true);
      const res = await request.delete(API_ENDPOINTS.ATTENDANCES.DELETE(deleteTarget.id));
      if (res.success) {
        toast.success("Data presensi berhasil dihapus.");
        setDeleteTarget(null);
        fetchAttendances();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Gagal menghapus data presensi");
    } finally {
      setIsDeleting(false);
    }
  };

  const handleStudentChangeInForm = (studentId) => {
    const st = students.find((s) => s.id === parseInt(studentId));
    if (!st) return;
    const prog = (st.programs && st.programs.length > 0) ? st.programs[0] : st;
    const cType = prog.class_type || st.class_type || (st.is_home_visit ? "Privat Home Visit" : "Semi Privat");

    setFormData((prev) => {
      let resolvedTutorId = prev.tutor_id;
      if (role !== "tutor") {
        resolvedTutorId = prog.tutor_id || st.tutor_id || prev.tutor_id || tutors[0]?.id || "";
      }
      return {
        ...prev,
        student_id: studentId,
        tutor_id: resolvedTutorId,
        program_name: prog.program_name || st.program_name || prev.program_name,
        unit_name: prog.unit_name || st.unit_name || prev.unit_name,
        class_type: cType,
        is_home_visit: cType === "Privat Home Visit" ? 1 : 0,
        session_number: (prog.completed_sessions_month || 0) + 1,
        package_total: prog.package_sessions || 8,
      };
    });
  };

  const handleProgramChangeInForm = (progName) => {
    const st = students.find((s) => s.id === parseInt(formData.student_id));
    const matchedProg = st?.programs?.find((p) => p.program_name === progName);
    if (matchedProg) {
      const cType = matchedProg.class_type || formData.class_type;
      setFormData((prev) => ({
        ...prev,
        program_name: progName,
        class_type: cType,
        is_home_visit: cType === "Privat Home Visit" ? 1 : 0,
        unit_name: matchedProg.unit_name || prev.unit_name,
        session_number: (matchedProg.completed_sessions_month || 0) + 1,
        package_total: matchedProg.package_sessions || 8,
      }));
    } else {
      setFormData((prev) => ({
        ...prev,
        program_name: progName
      }));
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    try {
      setIsSaving(true);
      const isHome = formData.class_type === "Privat Home Visit" ? 1 : 0;
      let finalTutorId = formData.tutor_id;
      if (role === "tutor" && (!finalTutorId || finalTutorId === "")) {
        finalTutorId = currentTutor?.id || user?.tutor_id || tutors[0]?.id || "";
      }
      const payload = {
        ...formData,
        tutor_id: finalTutorId,
        is_home_visit: isHome
      };

      const res = editingAttendance
        ? await request.put(API_ENDPOINTS.ATTENDANCES.UPDATE(editingAttendance.id), payload)
        : await request.post(API_ENDPOINTS.ATTENDANCES.CREATE, payload);

      if (res.success) {
        toast.success(editingAttendance ? "Data presensi berhasil diperbarui!" : "Presensi dan catatan belajar berhasil disimpan!");
        setIsModalOpen(false);
        setEditingAttendance(null);
        // Pastikan jika tanggal diubah ke bulan lain saat filter bulan aktif, filter otomatis menyesuaikan agar data langsung terlihat & tersortir
        const savedMonth = formData.date ? formData.date.substring(0, 7) : "";
        if (periodFilter !== "Semua Periode" && savedMonth && periodFilter !== savedMonth) {
          setPeriodFilter(savedMonth);
          setPage(1);
        } else {
          fetchAttendances();
        }
      }
    } catch (err) {
      toast.error(err.response?.data?.message || "Gagal menyimpan absensi");
    } finally {
      setIsSaving(false);
    }
  };

  const getStatusBadge = (st) => {
    switch (st) {
      case "hadir":
        return <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800"><CheckCircle className="w-3 h-3" /> Hadir Terlaksana</span>;
      case "izin":
        return <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800"><Clock className="w-3 h-3" /> Izin</span>;
      case "sakit":
        return <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-sky-100 text-sky-800"><AlertCircle className="w-3 h-3" /> Sakit</span>;
      case "alfa":
        return <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-rose-100 text-rose-800"><XCircle className="w-3 h-3" /> Alfa</span>;
      default:
        return <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700">{st}</span>;
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <span className="text-xs font-bold uppercase tracking-wider text-primary-600">
            {role === "parent" ? "Portal Orang Tua" : role === "tutor" ? "Portal Tutor Pengajar" : "Manajemen Presensi"}
          </span>
          <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight mt-0.5">
            {role === "parent" ? "Riwayat Kehadiran Ananda" : role === "tutor" ? "Presensi & Jurnal Mengajar Saya" : "Absensi & Presensi Sesi Bimbingan"}
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            {role === "tutor"
              ? "Catat kehadiran siswa asuhan Anda dan ringkasan catatan materi setelah setiap sesi bimbingan selesai."
              : "Sesi yang benar-benar terlaksana (Hadir) menjadi dasar perhitungan progress siswa, rekap kehadiran, dan honor tutor."}
          </p>
        </div>

        {role !== "parent" && (
          <button
            onClick={handleOpenCreate}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-xs font-bold shadow-sm transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Catat Kehadiran Baru
          </button>
        )}
      </div>

      {/* Parent Filter Bar */}
      {role === "parent" && <ParentFilterBar />}

      {/* Filter & Search Bar */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs flex flex-col sm:flex-row gap-3 items-center justify-between">
        <DebouncedSearch
          placeholder="Cari nama siswa, materi, topik..."
          onSearch={(val) => {
            setSearch(val);
            setPage(1);
          }}
          className="w-full sm:w-80"
        />

        <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
          {/* Filter Periode Bulanan */}
          <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-1">
            <Calendar className="w-3.5 h-3.5 text-primary-600 shrink-0" />
            <select
              value={periodFilter}
              onChange={(e) => {
                setPeriodFilter(e.target.value);
                setPage(1);
              }}
              className="bg-transparent text-xs font-bold text-slate-800 focus:outline-none cursor-pointer"
            >
              <option value="Semua Periode">Semua Periode</option>
              {PERIOD_MONTHS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>

          <input
            type="date"
            title="Filter Tanggal Spesifik"
            value={dateFilter}
            onChange={(e) => {
              setDateFilter(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-700 font-semibold cursor-pointer"
          />

          <select
            value={unitFilter}
            onChange={(e) => {
              setUnitFilter(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-700 font-semibold cursor-pointer"
          >
            <option value="">Semua Unit Cabang</option>
            {units.map((u) => (
              <option key={u.id} value={u.name}>
                {u.name}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-700 font-semibold cursor-pointer"
          >
            <option value="">Semua Status Sesi</option>
            <option value="hadir">Hadir Terlaksana</option>
            <option value="izin">Izin</option>
            <option value="sakit">Sakit</option>
            <option value="alfa">Alfa</option>
          </select>
        </div>
      </div>

      {/* Attendance Table */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        {loading ? (
          <div className="p-6">
            <TableSkeleton rows={5} cols={7} />
          </div>
        ) : attendances.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase font-bold text-[11px]">
                <tr>
                  <th className="py-3.5 px-4">Tanggal & Jam</th>
                  <th className="py-3.5 px-4">Siswa & Kelas</th>
                  <th className="py-3.5 px-4">Tutor Pengajar</th>
                  <th className="py-3.5 px-4">Program & Unit</th>
                  <th className="py-3.5 px-4">Jenis Kelas</th>
                  <th className="py-3.5 px-4 text-center">Pertemuan Ke</th>
                  <th className="py-3.5 px-4 text-center">Status Sesi</th>
                  <th className="py-3.5 px-4 text-center">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {attendances.map((att) => (
                  <tr key={att.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-3.5 px-4">
                      <p className="font-extrabold text-slate-900">{formatDate(att.date)}</p>
                      <p className="text-[11px] text-slate-400 font-medium">
                        {formatTime(att.start_time)} - {formatTime(att.end_time)}
                      </p>
                    </td>

                    <td className="py-3.5 px-4">
                      <p className="font-extrabold text-slate-800">{att.student_name}</p>
                      <p className="text-[10px] text-slate-400">{att.class_grade}</p>
                      {att.topic && (
                        <p className="text-[11px] text-primary-700 font-medium truncate max-w-[200px] mt-0.5 flex items-center gap-1">
                          <BookOpen className="w-3 h-3 shrink-0 text-primary-600" />
                          <span>{att.topic}</span>
                        </p>
                      )}
                    </td>

                    <td className="py-3.5 px-4">
                      <p className="font-bold text-slate-800 flex items-center gap-1.5">
                        <User className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span>{att.tutor_name || "Tutor"}</span>
                      </p>
                    </td>

                    <td className="py-3.5 px-4">
                      <p className="font-semibold text-primary-700">{att.program_name}</p>
                      <p className="text-[10px] text-slate-500">{att.unit_name}</p>
                    </td>

                    <td className="py-3.5 px-4">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold ${
                          att.is_home_visit || att.class_type === "Privat Home Visit"
                            ? "bg-purple-100 text-purple-800 border border-purple-200"
                            : att.class_type?.includes("Online")
                            ? "bg-sky-100 text-sky-800"
                            : "bg-slate-100 text-slate-700"
                        }`}
                      >
                        {att.class_type || (att.is_home_visit ? "Privat Home Visit" : "Semi Privat")}
                      </span>
                    </td>

                    <td className="py-3.5 px-4 text-center">
                      <span className="inline-block px-2.5 py-1 rounded-xl bg-indigo-50 text-indigo-700 font-extrabold text-xs border border-indigo-100">
                        {att.session_number || 1} / {att.package_total || 8}
                      </span>
                    </td>

                    <td className="py-3.5 px-4 text-center">
                      {getStatusBadge(att.status)}
                    </td>

                    <td className="py-3.5 px-4 text-center">
                      <div className="inline-flex items-center justify-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setSelectedDetail(att)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold text-primary-700 bg-primary-50 hover:bg-primary-100 transition-colors cursor-pointer"
                        >
                          Detail
                        </button>
                        {role !== "parent" && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleOpenEdit(att)}
                              title="Edit Presensi & Detail"
                              className="p-1.5 text-slate-500 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors cursor-pointer"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(att)}
                              title="Hapus Presensi"
                              className="p-1.5 text-slate-500 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            icon={CheckSquare}
            title="Tidak Ada Riwayat Absensi"
            description="Belum ada catatan kehadiran yang tersimpan."
            actionText={role !== "parent" ? "Catat Kehadiran Baru" : undefined}
            onAction={role !== "parent" ? handleOpenCreate : undefined}
          />
        )}

        <Pagination
          currentPage={page}
          totalPages={totalPages}
          totalItems={total}
          limit={limit}
          onPageChange={setPage}
          onLimitChange={(newLimit) => {
            setLimit(newLimit);
            setPage(1);
          }}
        />
      </div>

      {/* Modal Add / Edit Attendance & Teaching Journal */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => {
          setIsModalOpen(false);
          setEditingAttendance(null);
        }}
        title={editingAttendance ? "Edit Presensi & Jurnal Sesi" : "Catat Kehadiran & Jurnal Sesi"}
        subtitle="Presensi sesi bimbingan belajar dan ringkasan materi harian"
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Unit Filter & Student Search in Modal */}
          <div className="p-3 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                  1. Filter Unit Cabang
                </label>
                <select
                  value={modalUnitFilter}
                  onChange={(e) => setModalUnitFilter(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs bg-white font-semibold"
                >
                  <option value="">-- Semua Unit Siswa --</option>
                  {units.map((u) => (
                    <option key={u.id} value={u.name}>
                      {u.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                  2. Cari Nama Siswa
                </label>
                <input
                  type="text"
                  placeholder="Ketik nama siswa..."
                  value={modalStudentSearch}
                  onChange={(e) => setModalStudentSearch(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs bg-white text-slate-800 placeholder-slate-400 focus:ring-2 focus:ring-primary-500/20"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                Pilih Siswa & Program * ({filteredStudentsForModal.length} siswa ditemukan)
              </label>
              <select
                value={formData.student_id}
                onChange={(e) => handleStudentChangeInForm(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs bg-white font-bold focus:ring-2 focus:ring-primary-500/20"
                required
              >
                <option value="">-- Pilih Siswa --</option>
                {filteredStudentsForModal.map((s) => {
                  const cType = s.programs?.[0]?.class_type || s.class_type || (s.is_home_visit ? "Privat Home Visit" : "Semi Privat");
                  const pName = s.programs?.[0]?.program_name || s.program_name || s.class_grade;
                  return (
                    <option key={s.id} value={s.id}>
                      {s.name} — {cType} ({pName})
                    </option>
                  );
                })}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                Program Les *
              </label>
              <select
                value={formData.program_name}
                onChange={(e) => handleProgramChangeInForm(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-bold bg-white"
              >
                {programs.map((p) => (
                  <option key={p.id} value={p.name}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                Tutor Pengajar *
              </label>
              {role === "tutor" ? (
                <div className="flex items-center gap-2 px-3 py-2 bg-emerald-50 border border-emerald-200 rounded-xl text-xs font-bold text-emerald-800">
                  <User className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span className="truncate">{currentTutor?.name || user?.name || "Tutor Pengajar"} (Anda)</span>
                </div>
              ) : (
                <select
                  value={formData.tutor_id}
                  onChange={(e) => setFormData({ ...formData, tutor_id: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-bold bg-white"
                  required
                >
                  <option value="">-- Pilih Tutor Pengajar --</option>
                  {tutors.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                Jenis Kelas
              </label>
              <select
                value={formData.class_type}
                onChange={(e) => {
                  const ct = e.target.value;
                  setFormData({
                    ...formData,
                    class_type: ct,
                    is_home_visit: ct === "Privat Home Visit" ? 1 : 0
                  });
                }}
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-semibold"
              >
                <option value="Semi Privat">Semi Privat</option>
                <option value="Privat di Tempat Les">Privat di Tempat Les</option>
                <option value="Online Privat">Online Privat</option>
                <option value="Privat Home Visit">Privat Home Visit</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                Unit / Lokasi
              </label>
              <select
                value={formData.unit_name}
                onChange={(e) => setFormData({ ...formData, unit_name: e.target.value })}
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-semibold"
              >
                {units.map((u) => (
                  <option key={u.id} value={u.name}>
                    {u.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                Pertemuan X dari Y
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  min="1"
                  max="20"
                  value={formData.session_number}
                  onChange={(e) => setFormData({ ...formData, session_number: parseInt(e.target.value) })}
                  className="w-14 px-2 py-2 border border-slate-200 rounded-xl text-xs font-bold text-center"
                />
                <span className="text-xs text-slate-400 font-bold">/</span>
                <select
                  value={formData.package_total}
                  onChange={(e) => setFormData({ ...formData, package_total: parseInt(e.target.value) })}
                  className="flex-1 px-2 py-2 border border-slate-200 rounded-xl text-xs font-bold"
                >
                  <option value={4}>4 Sesi</option>
                  <option value={8}>8 Sesi</option>
                  <option value={12}>12 Sesi</option>
                </select>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                Tanggal Pertemuan *
              </label>
              <input
                type="date"
                value={formData.date}
                onChange={(e) => setFormData({ ...formData, date: e.target.value })}
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-semibold"
                required
              >
              </input>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                Status Kehadiran *
              </label>
              <select
                value={formData.status}
                onChange={(e) => setFormData({ ...formData, status: e.target.value })}
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-bold text-emerald-800 bg-emerald-50/50"
              >
                <option value="hadir">Hadir (Sesi Terlaksana)</option>
                <option value="izin">Izin</option>
                <option value="sakit">Sakit</option>
                <option value="alfa">Alfa</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                Waktu Sesi
              </label>
              <input
                type="text"
                value={`${formData.start_time} - ${formData.end_time} (${formData.duration_minutes}m)`}
                disabled
                className="w-full px-3 py-2 bg-slate-100 border border-slate-200 rounded-xl text-xs font-bold text-slate-500"
              />
            </div>
          </div>

          {/* Integrated Brief Journal */}
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-extrabold uppercase text-slate-800 flex items-center gap-1.5">
                <BookOpen className="w-4 h-4 text-primary-600" />
                Catatan Jurnal Sesi:
              </span>
              <span className="text-[11px] font-bold text-slate-500 bg-slate-200/70 px-2.5 py-0.5 rounded-full">
                Opsional / Boleh Dikosongkan
              </span>
            </div>
            <p className="text-[11px] text-slate-500">
              Catatan materi dan capaian belajar siswa tidak wajib diisi saat ini (bisa dikosongkan atau dilengkapi nanti).
            </p>

            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">
                Materi / Topik Pembelajaran <span className="text-slate-400 font-normal">(Opsional)</span>
              </label>
              <input
                type="text"
                value={formData.topic}
                onChange={(e) => setFormData({ ...formData, topic: e.target.value })}
                placeholder="Contoh: Operasi Pecahan / Phonics / Tahsin Surah Al-Mulk (Boleh dikosongkan)"
                className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-semibold focus:ring-2 focus:ring-primary-500/20"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">
                Capaian Singkat Sesi Ini <span className="text-slate-400 font-normal">(Opsional)</span>
              </label>
              <textarea
                rows={2}
                value={formData.targets_achieved}
                onChange={(e) => setFormData({ ...formData, targets_achieved: e.target.value })}
                placeholder="Contoh: Mampu menyelesaikan latihan dengan baik dan mandiri..."
                className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs focus:ring-2 focus:ring-primary-500/20"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-1">
                  Tugas Rumah / PR <span className="text-slate-400 font-normal">(Jika Ada)</span>
                </label>
                <input
                  type="text"
                  value={formData.homework}
                  onChange={(e) => setFormData({ ...formData, homework: e.target.value })}
                  placeholder="Latihan hal. 14 no 1-5 di buku fisik"
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-1">
                  Catatan Khusus Sesi <span className="text-slate-400 font-normal">(Opsional)</span>
                </label>
                <input
                  type="text"
                  value={formData.progress_notes}
                  onChange={(e) => setFormData({ ...formData, progress_notes: e.target.value })}
                  placeholder="Ananda sangat antusias belajar"
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs"
                />
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setIsModalOpen(false)}
              className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="px-5 py-2 text-xs font-bold text-white bg-primary-600 hover:bg-primary-700 rounded-xl transition-colors disabled:opacity-50"
            >
              {isSaving ? "Menyimpan..." : "Simpan Presensi"}
            </button>
          </div>
        </form>
      </Modal>

      {/* Detail Modal */}
      <Modal
        isOpen={!!selectedDetail}
        onClose={() => setSelectedDetail(null)}
        title="Detail Presensi & Jurnal Sesi"
        subtitle="Informasi lengkap sesi bimbingan belajar"
        maxWidth="max-w-lg"
      >
        {selectedDetail && (
          <div className="space-y-4 text-xs">
            {/* Overview Card */}
            <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="font-extrabold text-sm text-slate-900">
                  {selectedDetail.student_name}
                </span>
                {getStatusBadge(selectedDetail.status)}
              </div>
              <div className="grid grid-cols-2 gap-2 text-slate-600 pt-1">
                <div>
                  <span className="text-[10px] text-slate-400 block uppercase font-bold">Program & Kelas:</span>
                  <p className="font-semibold text-slate-800">{selectedDetail.program_name} ({selectedDetail.class_grade})</p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block uppercase font-bold">Tutor Pengajar:</span>
                  <p className="font-semibold text-slate-800">{selectedDetail.tutor_name || "Tutor"}</p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block uppercase font-bold">Waktu Pertemuan:</span>
                  <p className="font-semibold text-slate-800">{formatDate(selectedDetail.date)}, {formatTime(selectedDetail.start_time)} - {formatTime(selectedDetail.end_time)}</p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block uppercase font-bold">Jenis Kelas / Unit:</span>
                  <p className="font-semibold text-slate-800">{selectedDetail.class_type} &bull; {selectedDetail.unit_name}</p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block uppercase font-bold">Pertemuan Ke:</span>
                  <p className="font-bold text-indigo-700">Sesi {selectedDetail.session_number || 1} dari {selectedDetail.package_total || 8}</p>
                </div>
              </div>
            </div>

            {/* Teaching Journal Card */}
            <div className="p-4 rounded-2xl border border-slate-200 bg-white space-y-3">
              <span className="text-xs font-extrabold uppercase text-slate-800 flex items-center gap-1.5">
                <BookOpen className="w-4 h-4 text-primary-600" />
                Catatan Jurnal Sesi:
              </span>

              {selectedDetail.topic ? (
                <div className="space-y-2">
                  <div>
                    <span className="text-[10px] uppercase font-bold text-slate-400 block">Materi / Topik:</span>
                    <p className="font-bold text-slate-800 text-sm">{selectedDetail.topic}</p>
                  </div>
                  {selectedDetail.targets_achieved && (
                    <div>
                      <span className="text-[10px] uppercase font-bold text-slate-400 block">Capaian Pembelajaran:</span>
                      <p className="text-slate-700 bg-slate-50 p-2 rounded-xl border border-slate-100">{selectedDetail.targets_achieved}</p>
                    </div>
                  )}
                  {selectedDetail.homework && (
                    <div>
                      <span className="text-[10px] uppercase font-bold text-slate-400 block">Tugas Rumah / PR:</span>
                      <p className="text-amber-900 bg-amber-50/70 p-2 rounded-xl border border-amber-100">{selectedDetail.homework}</p>
                    </div>
                  )}
                  {selectedDetail.progress_notes && (
                    <div>
                      <span className="text-[10px] uppercase font-bold text-slate-400 block">Catatan Khusus:</span>
                      <p className="text-slate-600 italic">"{selectedDetail.progress_notes}"</p>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-slate-400 italic py-2">
                  Tidak ada catatan materi / jurnal khusus pada sesi ini.
                </p>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              {role !== "parent" && (
                <button
                  type="button"
                  onClick={() => handleOpenEdit(selectedDetail)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-amber-500 hover:bg-amber-600 rounded-xl transition-colors cursor-pointer"
                >
                  <Edit2 className="w-3.5 h-3.5" />
                  Edit Presensi & Detail
                </button>
              )}
              <button
                type="button"
                onClick={() => setSelectedDetail(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors cursor-pointer"
              >
                Tutup
              </button>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        isOpen={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDeleteAttendance}
        title="Hapus Catatan Presensi?"
        message={`Data absensi siswa ${deleteTarget?.student_name || ""} pada ${deleteTarget?.date ? formatDate(deleteTarget.date) : ""} akan dihapus permanen.`}
        isLoading={isDeleting}
      />
    </div>
  );
}
