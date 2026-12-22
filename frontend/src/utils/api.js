import axios from "axios";
import toast from "react-hot-toast";

export const API_BASE_URL = import.meta.env.VITE_API_URL || "https://api.kingcreativestudio.my.id/rumbala/api";
export const SERVER_BASE_URL = "https://api.kingcreativestudio.my.id/rumbala";

export const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    "Content-Type": "application/json",
  },
});

// Interceptor to attach JWT token to all requests
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem("rumbala_token");
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Interceptor to handle global 401 / expired token (401 or 403 token invalid)
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error.response?.status;
    const message = error.response?.data?.message || "";
    const isTokenExpiredOrInvalid =
      status === 401 ||
      (status === 403 && /token|sesi/i.test(message));

    if (isTokenExpiredOrInvalid) {
      localStorage.removeItem("rumbala_token");
      localStorage.removeItem("rumbala_user");
      window.dispatchEvent(new Event("rumbala:session-expired"));
      toast.error("Sesi Anda telah berakhir. Silakan login kembali.", {
        id: "session-expired",
      });
      if (window.location.pathname !== "/login") {
        window.location.href = "/login";
      }
    }
    return Promise.reject(error);
  }
);
