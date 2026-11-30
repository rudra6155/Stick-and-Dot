"use client";

import React, { createContext, useContext, useState, useEffect, useMemo } from "react";
import { createClient } from "@/utils/supabase/client";
import { AuthModal } from "@/components/AuthModal";

interface AuthContextType {
  user: any;
  loading: boolean;
  openAuthModal: (redirectUrl?: string) => void;
  closeAuthModal: () => void;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [redirectUrl, setRedirectUrl] = useState<string | undefined>(undefined);
  
  // Memoize client so it's not recreated on every render
  const supabase = useMemo(() => createClient(), []);

  useEffect(() => {
    let isCurrent = true;

    supabase.auth.getUser().then(({ data }) => {
      if (isCurrent) {
        setUser(data?.user ?? null);
      }
    }).catch(err => {
      console.error('Auth context getUser error:', err);
      if (isCurrent) setUser(null);
    }).finally(() => {
      if (isCurrent) setLoading(false);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (isCurrent) {
        setUser(session?.user ?? null);
        setLoading(false);
      }
    });

    return () => {
      isCurrent = false;
      subscription.unsubscribe();
    };
  }, [supabase.auth]);

  const openAuthModal = (url?: string) => {
    setRedirectUrl(url);
    setIsModalOpen(true);
  };

  const closeAuthModal = () => {
    setIsModalOpen(false);
    setRedirectUrl(undefined);
  };

  const signOut = async () => {
    try {
      await supabase.auth.signOut();
    } catch (err) {
      console.error('Auth context signOut error:', err);
    } finally {
      setUser(null);
      if (typeof window !== 'undefined') {
        window.location.href = '/';
      }
    }
  };

  return (
    <AuthContext.Provider value={{ user, loading, openAuthModal, closeAuthModal, signOut }}>
      {children}
      {isModalOpen && <AuthModal redirectUrl={redirectUrl} onClose={closeAuthModal} />}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
